// Draft 2020-12 cannot compare the first and last coordinates of a ring.
export function addProtocolKeywords(ajv) {
  const { _ } = ajv.constructor;
  ajv.addKeyword({
    keyword: "closedRing",
    type: "array",
    schemaType: "boolean",
    error: { message: "must be a closed polygon ring" },
    code(context) {
      const { data, schema } = context;
      if (!schema) return;
      const first = _`${data}[0]`;
      const last = _`${data}[${data}.length - 1]`;
      context.fail(_`!${first} || !${last} || ${first}[0] !== ${last}[0] || ${first}[1] !== ${last}[1]`);
    },
  });
}
