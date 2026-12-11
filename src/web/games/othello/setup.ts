import { standardOthelloDimensions } from "../../../games/othello/rules.js";
import { mountSetupFields, type InstallGameSetup } from "../setup-fields.js";
import { rectangleFields, rectangleInputs } from "../shared/rectangle-fields.js";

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
