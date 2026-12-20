import ts from "typescript";

// Rust owns the shapes. All clients of a position share its arrays and
// objects, so expose read-only properties and collections throughout.
export function viewTypes(text) {
  const source = ts.createSourceFile("views.generated.ts", text, ts.ScriptTarget.ESNext);
  const result = ts.transform(source, [context => {
    const { factory } = context;
    function visit(node) {
      const type = ts.visitEachChild(node, visit, context);
      if (ts.isPropertySignature(type)) {
        return factory.updatePropertySignature(type, [factory.createModifier(ts.SyntaxKind.ReadonlyKeyword)],
          type.name, type.questionToken, type.type);
      }
      if (ts.isTypeReferenceNode(type) && ts.isIdentifier(type.typeName)) {
        if (type.typeName.text === "Array") return factory.createTypeReferenceNode("ReadonlyArray", type.typeArguments);
        if (type.typeName.text === "Record") return factory.createTypeReferenceNode("Readonly", [type]);
      }
      return type;
    }
    return visit;
  }]);
  const printer = ts.createPrinter({ newLine: ts.NewLineKind.LineFeed });
  const output = printer.printFile(result.transformed[0]);
  result.dispose();
  return output;
}
