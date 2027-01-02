// JSTS declares bufferOp and all ring accessors as any. Atlas expands a single Polygon.
interface Ring {
  getCoordinates(): { x: number; y: number }[];
}
declare const BufferOp: {
  bufferOp(polygon: object, distance: number, quadrantSegments: number): {
    getExteriorRing(): Ring;
    getNumInteriorRing(): number;
    getInteriorRingN(index: number): Ring;
  };
};
export default BufferOp;
