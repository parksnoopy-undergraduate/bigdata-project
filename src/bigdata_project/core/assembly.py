"""Fixed class/signature assembler. It checks syntax, NOT security or paper fidelity."""

import ast
import re
import textwrap

MAX_BODY_BYTES = 65536


def assemble_module(method_id: str, profile_id: str, run_body: str) -> str:
    if not re.fullmatch(r"[a-z][a-z0-9_]{0,63}", method_id):
        raise ValueError("Invalid method_id")
    if not re.fullmatch(r"[a-z][a-z0-9_.]*/v[1-9][0-9]*", profile_id):
        raise ValueError("Invalid profile_id")
    if not isinstance(run_body, str) or not run_body.strip():
        raise ValueError("Empty run_body")
    if len(run_body.encode("utf-8")) > MAX_BODY_BYTES:
        raise ValueError("run_body exceeds input limit")
    body = textwrap.dedent(run_body).strip()
    source = (
        "from bigdata_project.core.contracts import ComparisonModule, OutputRecord\n\n"
        "class GeneratedComparisonModule(ComparisonModule):\n"
        f"    method_id = {method_id!r}\n"
        f"    profile_id = {profile_id!r}\n\n"
        "    def run(self, inputs, parameters, context):\n"
        + textwrap.indent(body, "        ")
        + "\n"
    )
    tree = ast.parse(source)
    # This also rejects return/yield/await placement problems without executing code.
    compile(tree, "<generated-module>", "exec")
    run_node = tree.body[1].body[2]

    class ReturnFinder(ast.NodeVisitor):
        found = False

        def visit_Return(self, node):
            if node.value is not None:
                self.found = True

        def visit_FunctionDef(self, node):
            pass

        visit_AsyncFunctionDef = visit_FunctionDef

        def visit_ClassDef(self, node):
            pass

        def visit_Lambda(self, node):
            pass

    finder = ReturnFinder()
    for statement in run_node.body:
        finder.visit(statement)
    if not finder.found:
        raise ValueError("run_body must return outputs in the run method")
    # Imports/capabilities need the future profile policy and isolation implementation.
    return source
