// Faithful-enough typebox stub for behavior tests: every builder returns a
// schema-shaped object; the extension only passes these to registerTool.
const schema = (extra = {}) => ({ type: "object", ...extra });
export const Type = new Proxy({}, {
  get: (_target, prop) => (extra = {}) => schema({ [String(prop)]: extra }),
});
