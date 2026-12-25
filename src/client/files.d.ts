// The build works this out from map outlines: see scripts/land.ts.
declare module "land-dots" {
  const land: [country: string, dots: number[]][];
  export default land;
}
