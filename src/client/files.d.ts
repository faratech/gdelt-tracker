// The build copies these files and replaces the import with their address.
declare module "world-atlas/countries-50m.json" {
  const url: string;
  export default url;
}
