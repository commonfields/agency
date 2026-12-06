const fs = require("node:fs");
const path = require("node:path");
const { getDefaultConfig } = require("expo/metro-config");
const config = getDefaultConfig(__dirname);
const packages = path.resolve(__dirname, "../../packages") + path.sep;
// Shared packages use NodeNext .js specifiers pointing at TypeScript sources.
// Resolve only existing sibling sources there; keep Metro's normal resolution
// for the app, dependencies and real JavaScript files.
config.resolver.resolveRequest = (context, name, platform) => {
  if (context.originModulePath.startsWith(packages) && name.startsWith(".") && name.endsWith(".js")) {
    const source = path.resolve(path.dirname(context.originModulePath), name.slice(0, -3) + ".ts");
    if (source.startsWith(packages) && fs.existsSync(source)) {
      return context.resolveRequest(context, source, platform);
    }
  }
  return context.resolveRequest(context, name, platform);
};
module.exports = config;
