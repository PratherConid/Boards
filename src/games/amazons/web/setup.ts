import type { InstallGameSetup } from "../../../web/setup/fields.js";

export const installAmazonsSetup: InstallGameSetup = () => ({
  read: () => ({ config: { game: "amazons" } }),
});
