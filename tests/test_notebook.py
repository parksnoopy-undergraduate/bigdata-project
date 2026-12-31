import unittest

from bigdata_project.core.notebook import make_notebook


class NotebookTemplateTests(unittest.TestCase):
    def test_template_has_no_fabricated_execution(self):
        notebook = make_notebook()
        self.assertEqual(notebook["nbformat"], 4)
        for cell in notebook["cells"]:
            if cell["cell_type"] == "code":
                self.assertIsNone(cell["execution_count"])
                self.assertEqual(cell["outputs"], [])

    def test_cell_ids_unique(self):
        notebook = make_notebook()
        ids = [cell["id"] for cell in notebook["cells"]]
        self.assertEqual(len(ids), len(set(ids)))

    def test_scope_not_reproduction(self):
        info = make_notebook()["metadata"]["research_agent"]
        self.assertFalse(info["paper_reproduction"])
        self.assertFalse(info["browser_verified"])


if __name__ == "__main__":
    unittest.main()
