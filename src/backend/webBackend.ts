import type {
  BuildResult,
  ClassModel,
  DiagramResult,
  ExampleInfo,
  GeneratedFile,
  LanguageInfo,
  ProjectSnapshot,
  RunOutcome,
  SourceEntry,
  WriteOutcome,
} from "../types";
import type { Backend } from "./types";

const modules = import.meta.glob("../../examples/*/*.{java,py,kt}", {
  query: "?raw",
  import: "default",
  eager: true,
}) as Record<string, string>;

const DESKTOP_ONLY =
  "Esta función solo está disponible en la aplicación de escritorio. Arranca con «pnpm tauri dev».";

const KEYWORDS: Record<"java" | "kotlin" | "python", string[]> = {
  java: [
    "abstract",
    "assert",
    "boolean",
    "break",
    "byte",
    "case",
    "catch",
    "char",
    "class",
    "const",
    "continue",
    "default",
    "do",
    "double",
    "else",
    "enum",
    "extends",
    "final",
    "finally",
    "float",
    "for",
    "goto",
    "if",
    "implements",
    "import",
    "instanceof",
    "int",
    "interface",
    "long",
    "native",
    "new",
    "package",
    "private",
    "protected",
    "public",
    "return",
    "short",
    "static",
    "strictfp",
    "super",
    "switch",
    "synchronized",
    "this",
    "throw",
    "throws",
    "transient",
    "try",
    "void",
    "volatile",
    "while",
  ],
  kotlin: [
    "as",
    "break",
    "class",
    "continue",
    "do",
    "else",
    "false",
    "for",
    "fun",
    "if",
    "in",
    "interface",
    "is",
    "null",
    "object",
    "package",
    "return",
    "super",
    "this",
    "throw",
    "true",
    "try",
    "typealias",
    "typeof",
    "val",
    "var",
    "when",
    "while",
  ],
  python: [
    "False",
    "None",
    "True",
    "and",
    "as",
    "assert",
    "async",
    "await",
    "break",
    "class",
    "continue",
    "def",
    "del",
    "elif",
    "else",
    "except",
    "finally",
    "for",
    "from",
    "global",
    "if",
    "import",
    "in",
    "is",
    "lambda",
    "nonlocal",
    "not",
    "or",
    "pass",
    "raise",
    "return",
    "try",
    "while",
    "with",
    "yield",
  ],
};

function validateStem(stem: string, language: "java" | "kotlin" | "python"): boolean {
  const shape = language === "java" ? /^[\p{L}_$][\p{L}\p{N}_$]*$/u : /^[\p{L}_][\p{L}\p{N}_]*$/u;
  return (
    shape.test(stem) &&
    !KEYWORDS[language].includes(stem) &&
    !(language === "python" && stem === "__init__")
  );
}

function languageOf(id: string): string {
  if (id.endsWith("_python")) return "python";
  if (id.endsWith("_kotlin")) return "kotlin";
  return "java";
}

type Demo = {
  id: string;
  name: string;
  files: SourceEntry[];
};

function exampleName(id: string): string {
  return id
    .split(/[-_]/)
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(" ");
}

const demos: Demo[] = (() => {
  const grouped = new Map<string, SourceEntry[]>();
  for (const [path, content] of Object.entries(modules)) {
    const parts = path.split("/");
    const name = parts.pop() ?? path;
    const id = parts.pop();
    if (!id) continue;
    const files = grouped.get(id) ?? [];
    files.push({ path: name, relative: name, name, content });
    grouped.set(id, files);
  }

  return Array.from(grouped.entries())
    .map(([id, files]) => ({
      id,
      name: exampleName(id),
      files: files.sort((a, b) => a.relative.localeCompare(b.relative)),
    }))
    .sort((a, b) => a.name.localeCompare(b.name));
})();

function projectFor(example: string): ProjectSnapshot | null {
  const demo = demos.find((candidate) => candidate.id === example);
  if (!demo) return null;
  return {
    root: `(demostración web · ${demo.name})`,
    language: languageOf(demo.id),
    files: demo.files.map((file) => ({ ...file })),
  };
}

const EMPTY: ProjectSnapshot = { root: "(demostración web)", language: "java", files: [] };

let current: ProjectSnapshot = projectFor(demos[0]?.id ?? "") ?? EMPTY;

export const webBackend: Backend = {
  async listLanguages(): Promise<LanguageInfo[]> {
    return [
      {
        id: "java",
        name: "Java",
        extensions: ["java"],
        compileLabel: "Compilar",
        entryLabel: "Clase principal",
      },
      {
        id: "python",
        name: "Python",
        extensions: ["py"],
        compileLabel: "Comprobar sintaxis",
        entryLabel: "Módulo principal",
      },
      {
        id: "kotlin",
        name: "Kotlin",
        extensions: ["kt"],
        compileLabel: "Compilar",
        entryLabel: "Archivo principal",
      },
    ];
  },

  async listExamples(): Promise<ExampleInfo[]> {
    return demos.map((demo) => ({
      id: demo.id,
      name: demo.name,
      files: demo.files.length,
    }));
  },

  async selectProject(): Promise<ProjectSnapshot | null> {
    return current;
  },

  async currentProject(): Promise<ProjectSnapshot | null> {
    return current;
  },

  async openProject(): Promise<ProjectSnapshot> {
    throw new Error(DESKTOP_ONLY);
  },

  async loadExample(example: string): Promise<ProjectSnapshot> {
    const next = projectFor(example);
    if (!next) {
      throw new Error(`No existe el ejemplo «${example}».`);
    }
    current = next;
    return next;
  },

  async readSource(path: string): Promise<string> {
    return current.files.find((file) => file.path === path)?.content ?? "";
  },

  async writeSource(path: string, content: string): Promise<void> {
    const file = current.files.find((candidate) => candidate.path === path);
    if (!file) {
      throw new Error(`No existe el archivo «${path}».`);
    }
    file.content = content;
  },

  async createSource(rawName: string): Promise<SourceEntry> {
    const name = rawName.trim();
    const lower = name.toLowerCase();
    if (!name) {
      throw new Error("Escribe un nombre de archivo.");
    }
    if (name.includes("/") || name.includes("\\") || name.includes("..")) {
      throw new Error("El nombre no puede contener rutas.");
    }
    if (current.files.some((file) => file.path === name)) {
      throw new Error(`Ya existe «${name}».`);
    }
    const stem = name.replace(/\.(java|py|kt)$/i, "");
    let content: string;
    if (lower.endsWith(".py")) {
      if (!validateStem(stem, "python")) {
        throw new Error(`«${stem}» no es un nombre de módulo válido en Python.`);
      }
      content = `def ${stem}():\n    pass\n`;
    } else if (lower.endsWith(".kt")) {
      if (!validateStem(stem, "kotlin")) {
        throw new Error(`«${stem}» no es un nombre de clase válido en Kotlin.`);
      }
      content = `class ${stem} {\n}\n`;
    } else if (lower.endsWith(".java")) {
      if (!validateStem(stem, "java")) {
        throw new Error(`«${stem}» no es un nombre de clase válido en Java.`);
      }
      content = `public class ${stem} {\n}\n`;
    } else {
      throw new Error("Extensión no reconocida. Usa .java, .py o .kt.");
    }
    const entry: SourceEntry = { path: name, relative: name, name, content };
    current.files.push(entry);
    return entry;
  },

  async renameSource(path: string, rawName: string): Promise<SourceEntry> {
    const file = current.files.find((candidate) => candidate.path === path);
    if (!file) {
      throw new Error(`No existe el archivo «${path}».`);
    }
    const name = rawName.trim();
    if (!name) {
      throw new Error("Escribe un nombre de archivo.");
    }
    if (name.includes("/") || name.includes("\\") || name.includes("..")) {
      throw new Error("El nombre no puede contener rutas.");
    }
    const extensionOf = (value: string) => value.split(".").pop()?.toLowerCase() ?? "";
    const oldExtension = extensionOf(file.name);
    if (extensionOf(name) !== oldExtension) {
      throw new Error(`El nombre debe mantener la extensión .${oldExtension}.`);
    }
    if (current.files.some((candidate) => candidate.path === name)) {
      throw new Error(`Ya existe «${name}».`);
    }
    const stem = name.replace(/\.(java|py|kt)$/i, "");
    const language = oldExtension === "py" ? "python" : oldExtension === "kt" ? "kotlin" : "java";
    if (!validateStem(stem, language)) {
      throw new Error(`«${stem}» no es un nombre válido en ${language}.`);
    }
    file.path = name;
    file.relative = name;
    file.name = name;
    return { ...file };
  },

  async deleteSource(path: string): Promise<void> {
    const index = current.files.findIndex((candidate) => candidate.path === path);
    if (index === -1) {
      throw new Error(`No existe el archivo «${path}».`);
    }
    current.files.splice(index, 1);
  },

  async compile(): Promise<BuildResult> {
    return {
      success: false,
      diagnostics: [
        {
          severity: "error",
          message: DESKTOP_ONLY,
          file: null,
          line: null,
          column: null,
        },
      ],
    };
  },

  async run(): Promise<RunOutcome> {
    throw new Error(DESKTOP_ONLY);
  },

  async stopRun(): Promise<void> {
    // En la demo web no hay procesos que detener.
  },

  async classDiagram(): Promise<DiagramResult> {
    throw new Error(DESKTOP_ONLY);
  },

  async generateCode(_classes: ClassModel[], _language: string): Promise<GeneratedFile[]> {
    throw new Error(DESKTOP_ONLY);
  },

  async writeGeneratedFiles(_files: GeneratedFile[], _overwrite: boolean): Promise<WriteOutcome> {
    throw new Error(DESKTOP_ONLY);
  },

  async watchCloseRequests(isDirty: () => boolean, _onRequest: () => void): Promise<() => void> {
    const handler = (event: BeforeUnloadEvent) => {
      if (isDirty()) {
        event.preventDefault();
      }
    };
    window.addEventListener("beforeunload", handler);
    return () => window.removeEventListener("beforeunload", handler);
  },

  async closeWindow(): Promise<void> {
    window.close();
  },
};
