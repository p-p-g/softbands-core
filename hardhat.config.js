require("ts-node/register/transpile-only");
require("dotenv").config();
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
      // Tell Hardhat which hardfork is active on Arbitrum (chainId 42161) at the fork block.
      chains: {
        42161: {
          hardforkHistory: {
            shanghai: 0,
          },
        },
      },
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
    // Second local node for fresh-fork deploys without disturbing the main anvil on 8545.
    localhost2: {
      url: "http://127.0.0.1:8546",
      chainId: 31337,
    },
    arbitrum: {
      url: process.env.ARBITRUM_RPC_URL || "https://arb1.arbitrum.io/rpc",
      chainId: 42161,
      accounts: process.env.PRIVATE_KEY ? [process.env.PRIVATE_KEY] : [],
    },
  },
  etherscan: {
    // Unified Etherscan v2 API — one key works across all supported chains.
    apiKey: process.env.ETHERSCAN_API_KEY || "",
    customChains: [
      {
        network: "arbitrum",
        chainId: 42161,
        urls: {
          apiURL: "https://api.arbiscan.io/api",
          browserURL: "https://arbiscan.io",
        },
      },
    ],
  },
};
