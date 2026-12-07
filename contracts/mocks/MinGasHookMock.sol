// SPDX-License-Identifier: MIT

pragma solidity ^0.8.0;

import { IERC20Hooks, Hook } from "../Hook.sol";

contract MinGasHookMock is Hook {
    error InsufficientGas();

    uint256 public immutable MIN_GAS;
    uint256 public calls;

    constructor(IERC20Hooks token_, uint256 minGas_) Hook(token_) {
        MIN_GAS = minGas_;
    }

    function _updateBalances(address /* from */, address /* to */, uint256 /* amount */) internal override {
        if (gasleft() < MIN_GAS) revert InsufficientGas();
        calls++;
    }
}
