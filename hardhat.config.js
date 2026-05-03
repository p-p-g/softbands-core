require("ts-node/register/transpile-only");
require("@nomicfoundation/hardhat-toolbox");

/** @type import('hardhat/config').HardhatUserConfig */
module.exports = {
  solidity: {
    compilers: [
      {
        version: "0.8.28",
        settings: {
          optimizer: {
            enabled: true,
            runs: 200,
          },
          viaIR: true,
        },
      },
      {
        version: "0.8.21",
      }
    ]
  },
  paths: {
    sources: "./contracts2",
  },
  networks: {
    hardhat: {
      chainId: 31337,
      blockGasLimit: 1_000_000_000,
      allowUnlimitedContractSize: true,
      hardfork: "shanghai",
      // Forking enabled only when FORK=1 (e.g. for deployFork.js).
      // Tests run faster without forking since they use Mock contracts.
      ...(process.env.FORK === "1" && {
        forking: {
          url: process.env.ARBITRUM_RPC_URL || "https://arb-mainnet.g.alchemy.com/v2/_1Vc89VgWt8zgRoT8TV8X",
          blockNumber: 458632000,
        },
      }),
    },
    localhost: {
      url: "http://127.0.0.1:8545",
      chainId: 31337,
    },
  },
};
