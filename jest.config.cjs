module.exports = {
  preset: "ts-jest",
  testEnvironment: "node",
  testMatch: ["**/*.test.ts"],
  moduleFileExtensions: ["ts", "tsx", "js", "jsx", "json"],
  clearMocks: true,
  // @noble/* ships ESM only, so run it through the project's Babel setup.
  transform: { "^.+\\.tsx?$": "ts-jest", "^.+\\.m?js$": "babel-jest" },
  transformIgnorePatterns: ["node_modules/(?!@noble/)"],
};
