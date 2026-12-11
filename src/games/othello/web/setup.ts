import { standardOthelloDimensions } from "../rules.js";
import { mountSetupFields, type InstallGameSetup } from "../../../web/setup/fields.js";
import { rectangleFields, rectangleInputs } from "../../../web/setup/rectangle-fields.js";

export const installOthelloSetup: InstallGameSetup = (host, changed) => {
  const fields = mountSetupFields(host, rectangleFields("othello", standardOthelloDimensions, 2));
  const { width, height } = rectangleInputs("othello");
  fields.addEventListener("change", () => changed());
  return {
    fields,
    read: () => ({
      config: { game: "othello", dimensions: { width: width.valueAsNumber, height: height.valueAsNumber } },
    }),
  };
};
