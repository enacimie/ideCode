import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import type {
  BuildResult,
  ClassModel,
  DiagramResult,
  ExampleInfo,
  GeneratedFile,
  LanguageInfo,
  ProjectSnapshot,
  RunChunk,
  RunOutcome,
  SourceEntry,
  WriteOutcome,
} from "../types";
import type { Backend } from "./types";

export const tauriBackend: Backend = {
  listLanguages(): Promise<LanguageInfo[]> {
    return invoke<LanguageInfo[]>("list_languages");
  },

  listExamples(): Promise<ExampleInfo[]> {
    return invoke<ExampleInfo[]>("list_examples");
  },

  selectProject(): Promise<ProjectSnapshot | null> {
    return invoke<ProjectSnapshot | null>("select_project");
  },

  currentProject(): Promise<ProjectSnapshot | null> {
    return invoke<ProjectSnapshot | null>("current_project");
  },

  openProject(path: string): Promise<ProjectSnapshot> {
    return invoke<ProjectSnapshot>("open_project", { path });
  },

  loadExample(example: string): Promise<ProjectSnapshot> {
    return invoke<ProjectSnapshot>("load_example", { example });
  },

  readSource(path: string): Promise<string> {
    return invoke<string>("read_source", { path });
  },

  writeSource(path: string, content: string): Promise<void> {
    return invoke<void>("write_source", { path, content });
  },

  createSource(name: string): Promise<SourceEntry> {
    return invoke<SourceEntry>("create_source", { name });
  },

  renameSource(path: string, newName: string): Promise<SourceEntry> {
    return invoke<SourceEntry>("rename_source", { path, newName });
  },

  deleteSource(path: string): Promise<void> {
    return invoke<void>("delete_source", { path });
  },

  compile(): Promise<BuildResult> {
    return invoke<BuildResult>("compile_project");
  },

  async run(
    entry: string | null,
    args: string[],
    onChunk: (chunk: RunChunk) => void,
  ): Promise<RunOutcome> {
    const unlisten = await listen<RunChunk[]>("run://output", (event) => {
      for (const chunk of event.payload) {
        onChunk(chunk);
      }
    });
    try {
      return await invoke<RunOutcome>("run_project", { entry, args });
    } finally {
      unlisten();
    }
  },

  stopRun(): Promise<void> {
    return invoke<void>("stop_run");
  },

  classDiagram(): Promise<DiagramResult> {
    return invoke<DiagramResult>("class_diagram");
  },

  generateCode(classes: ClassModel[], language: string): Promise<GeneratedFile[]> {
    return invoke<GeneratedFile[]>("generate_code", { classes, language });
  },

  writeGeneratedFiles(files: GeneratedFile[], overwrite: boolean): Promise<WriteOutcome> {
    return invoke<WriteOutcome>("write_generated_files", { files, overwrite });
  },

  async watchCloseRequests(isDirty: () => boolean, onRequest: () => void): Promise<() => void> {
    return await listen("app://close-requested", () => {
      if (isDirty()) {
        onRequest();
      } else {
        void (async () => {
          const { getCurrentWindow } = await import("@tauri-apps/api/window");
          await getCurrentWindow().destroy();
        })();
      }
    });
  },

  async closeWindow(): Promise<void> {
    const { getCurrentWindow } = await import("@tauri-apps/api/window");
    await getCurrentWindow().destroy();
  },
};
