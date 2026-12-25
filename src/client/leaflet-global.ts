import L from "leaflet";

// leaflet.markercluster is an older plugin that expects a global L. Import this
// module before it.
(globalThis as { L?: typeof L }).L = L;
