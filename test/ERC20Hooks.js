const { expect, ether } = require('@1inch/solidity-utils');
const hre = require('hardhat');
const { ethers } = hre;
const { loadFixture, setCode, takeSnapshot } = require('@nomicfoundation/hardhat-network-helpers');
const { shouldBehaveLikeERC20Hooks, shouldBehaveLikeERC20HooksTransfers } = require('./behaviors/ERC20Hooks.behavior');

const HOOK_COUNT_LIMITS = 10;
const HOOK_GAS_LIMIT = 200_000;

describe('ERC20Hooks', function () {
    let wallet1, wallet2;

    before(async function () {
        [wallet1, wallet2] = await ethers.getSigners();
    });

    async function initContracts (hookGasLimit = HOOK_GAS_LIMIT) {
        const ERC20HooksMock = await ethers.getContractFactory('ERC20HooksMock');
        const erc20Hooks = await ERC20HooksMock.deploy('ERC20HooksMock', 'EHM', HOOK_COUNT_LIMITS, hookGasLimit);
        await erc20Hooks.waitForDeployment();

        const amount = ether('1');
        await erc20Hooks.mint(wallet1, amount);
        return { erc20Hooks, HOOK_COUNT_LIMITS, amount };
    };

    async function initHook () {
        const { erc20Hooks, amount } = await initContracts();
        const HookMock = await ethers.getContractFactory('HookMock');
        const hook = await HookMock.deploy('HookMock', 'HM', erc20Hooks);
        await hook.waitForDeployment();
        return { erc20Hooks, hook, amount };
    };

    async function initWrongHook () {
        const { erc20Hooks, amount } = await initContracts();
        const BadHookMock = await ethers.getContractFactory('BadHookMock');
        const wrongHook = await BadHookMock.deploy('BadHookMock', 'WHM', erc20Hooks);
        await wrongHook.waitForDeployment();
        return { erc20Hooks, wrongHook, amount };
    };

    async function initGasLimitHookMock () {
        const { erc20Hooks, amount } = await initContracts();
        const GasLimitedHookMock = await ethers.getContractFactory('GasLimitedHookMock');
        const gasLimitHookMock = await GasLimitedHookMock.deploy(100_000, erc20Hooks);
        await gasLimitHookMock.waitForDeployment();
        return { erc20Hooks, gasLimitHookMock, amount };
    };

    async function initMinGasHookMock () {
        const { erc20Hooks, amount } = await initContracts();
        const MinGasHookMock = await ethers.getContractFactory('MinGasHookMock');
        const minGasHookMock = await MinGasHookMock.deploy(erc20Hooks, HOOK_GAS_LIMIT - 1500);
        await minGasHookMock.waitForDeployment();
        await erc20Hooks.addHook(minGasHookMock);
        return { erc20Hooks, minGasHookMock, amount };
    };

    async function delegateHook (implementation) {
        const [, , authority] = await ethers.getSigners();
        // Install the EIP-7702 designator directly; the authorization transaction is not under test.
        await setCode(authority.address, ethers.concat(['0xef0100', await implementation.getAddress()]));
        return implementation.attach(authority.address);
    }

    shouldBehaveLikeERC20Hooks(initContracts);

    shouldBehaveLikeERC20HooksTransfers(initContracts);

    it('should work with MockHook with small gas limit', async function () {
        const { erc20Hooks, hook } = await loadFixture(initHook);
        const estimateGas = await erc20Hooks.addHook.estimateGas(hook);
        expect(estimateGas).to.be.lt(HOOK_GAS_LIMIT);

        const receipt = await (await erc20Hooks.addHook(hook, { gasLimit: estimateGas })).wait();
        expect(receipt.gasUsed).to.be.lt(HOOK_GAS_LIMIT);

        expect(await erc20Hooks.hooks(wallet1)).to.have.deep.equals([await hook.getAddress()]);
    });

    it('should not fail when updateBalance returns gas bomb', async function () {
        if (hre.__SOLIDITY_COVERAGE_RUNNING) { this.skip(); }
        const { erc20Hooks, wrongHook } = await loadFixture(initWrongHook);
        await wrongHook.setReturnGasBomb(true);
        const receipt = await (await erc20Hooks.addHook(wrongHook)).wait();
        expect(receipt.gasUsed).to.be.lt(HOOK_GAS_LIMIT * 2);
        expect(await erc20Hooks.hooks(wallet1)).to.have.deep.equals([await wrongHook.getAddress()]);
    });

    it('should handle low-gas-related reverts in hooks', async function () {
        if (hre.__SOLIDITY_COVERAGE_RUNNING) { this.skip(); }
        const { erc20Hooks, gasLimitHookMock } = await loadFixture(initGasLimitHookMock);

        const estimateGas = await erc20Hooks.addHook.estimateGas(gasLimitHookMock);
        expect(estimateGas).to.be.lt(HOOK_GAS_LIMIT * 2);

        const receipt = await (await erc20Hooks.addHook(gasLimitHookMock, { gasLimit: estimateGas })).wait();
        expect(receipt.gasUsed).to.be.lt(HOOK_GAS_LIMIT * 2);

        expect(await erc20Hooks.hooks(wallet1)).to.have.deep.equals(
            [await gasLimitHookMock.getAddress()],
        );
    });

    it('should fail with low-gas-related reverts in hooks', async function () {
        if (hre.__SOLIDITY_COVERAGE_RUNNING) { this.skip(); }
        const { erc20Hooks, gasLimitHookMock } = await loadFixture(initGasLimitHookMock);

        await expect(erc20Hooks.addHook(gasLimitHookMock, { gasLimit: HOOK_GAS_LIMIT }))
            .to.be.revertedWithCustomError(gasLimitHookMock, 'InsufficientGas');
    });

    it('should not skip a hook that received less than the hook gas limit', async function () {
        if (hre.__SOLIDITY_COVERAGE_RUNNING) { this.skip(); }
        const { erc20Hooks, minGasHookMock } = await loadFixture(initMinGasHookMock);
        const callsBefore = await minGasHookMock.calls();
        const estimateGas = Number(await erc20Hooks.transfer.estimateGas(wallet2, 1));

        let succeeded = false;
        for (let gasLimit = estimateGas - 5000; gasLimit <= estimateGas + 5000; gasLimit += 50) {
            const snapshot = await takeSnapshot();
            let reverted = false;
            try {
                await (await erc20Hooks.transfer(wallet2, 1, { gasLimit })).wait();
            } catch {
                reverted = true;
            }
            if (!reverted) {
                succeeded = true;
                expect(await minGasHookMock.calls(), `hook skipped with tx gas ${gasLimit}`).to.equal(callsBefore + 1n);
            }
            await snapshot.restore();
        }
        expect(succeeded, 'expected at least one successful transfer').to.be.true;
    });

    it('propagates an underfunded delegated hook revert and updates it on a funded retry', async function () {
        if (hre.__SOLIDITY_COVERAGE_RUNNING) { this.skip(); }
        const { erc20Hooks } = await loadFixture(initContracts);
        const MinGasHookMock = await ethers.getContractFactory('MinGasHookMock');
        const implementation = await MinGasHookMock.deploy(erc20Hooks, HOOK_GAS_LIMIT - 1500);
        const hook = await delegateHook(implementation);
        await erc20Hooks.connect(wallet2).addHook(hook);

        // Each transfer starts a new transaction with both the hook and its implementation cold.
        await expect(erc20Hooks.transfer(wallet2, 1, { gasLimit: HOOK_GAS_LIMIT }))
            .to.be.revertedWithCustomError(hook, 'InsufficientGas');
        expect(await erc20Hooks.balanceOf(wallet2)).to.equal(0n);
        await erc20Hooks.transfer(wallet2, 1, { gasLimit: 2 * HOOK_GAS_LIMIT });
        expect(await hook.calls()).to.equal(1n);
        expect(await implementation.calls()).to.equal(0n);
        expect(await erc20Hooks.balanceOf(wallet2)).to.equal(1n);
    });

    it('preserves the transfer when a delegated hook exhausts its full stipend', async function () {
        // A 2,000-gas stipend cannot pay for the first storage write in HookMock._mint.
        const { erc20Hooks } = await initContracts(2000);
        const HookMock = await ethers.getContractFactory('HookMock');
        const hook = await delegateHook(await HookMock.deploy('H', 'H', erc20Hooks));
        await erc20Hooks.connect(wallet2).addHook(hook);
        await erc20Hooks.transfer(wallet2, 1, { gasLimit: HOOK_GAS_LIMIT });
        expect(await erc20Hooks.balanceOf(wallet2)).to.equal(1n);
        expect(await hook.balanceOf(wallet2)).to.equal(0n);
    });
});
