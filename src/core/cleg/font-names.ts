export const clegFontNames = [
  "Roboto-Regular", "OpenSans-Regular", "Montserrat-Regular", "Lato-Regular",
  "Roboto-Bold", "OpenSans-Bold", "Montserrat-Bold", "Lato-Bold",
] as const;

export type ClegFontName = typeof clegFontNames[number];
