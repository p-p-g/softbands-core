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
        },
      },
      {
        version: "0.8.21",
      }
    ]
  },
  networks: {
    hardhat: {
      blockGasLimit: 300_000_000,
      allowUnlimitedContractSize: true,
      hardfork: "berlin",
    },
  },
};
