// The build works this out from map outlines: see scripts/land.ts.
declare module "globe-shapes" {
  const shapes: import("../../scripts/land.ts").Globe;
  export default shapes;
}
