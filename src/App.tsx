import { useEffect, useRef, useState } from "react";
import { backend } from "./backend";
import { splitArgs } from "./args";
import { appendOutputLine } from "./outputLines";
import { ClassDesigner } from "./components/ClassDesigner";
import { CloseDialog } from "./components/CloseDialog";
import { ConfirmDialog } from "./components/ConfirmDialog";
import { CodeEditor } from "./components/CodeEditor";
import { DiagramPanel } from "./components/DiagramPanel";
import { FileTree } from "./components/FileTree";
import { OutputPanel, type OutputTab } from "./components/OutputPanel";
import { Toolbar } from "./components/Toolbar";
import type {
  Diagnostic,
  DiagramResult,
  ExampleInfo,
  LanguageInfo,
  Notice,
  OutputLine,
  ProjectSnapshot,
  RevealTarget,
  SourceEntry,
} from "./types";
import "./App.css";

const RUN_TIMEOUT_SECONDS = 30;
const SESSION_KEY = "idecode.session.v1";

type Session = {
  root?: string | null;
  args?: string;
  entry?: string;
  activePath?: string | null;
};

function loadSession(): Session {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(SESSION_KEY) ?? "{}");
    return typeof parsed === "object" && parsed !== null ? (parsed as Session) : {};
  } catch {
    return {};
  }
}

function messageOf(reason: unknown): string {
  return reason instanceof Error ? reason.message : String(reason);
}

export default function App() {
  const [project, setProject] = useState<ProjectSnapshot | null>(null);
  const [activePath, setActivePath] = useState<string | null>(null);
  const [dirty, setDirty] = useState<Set<string>>(new Set());
  const [diagnostics, setDiagnostics] = useState<Diagnostic[]>([]);
  const [lines, setLines] = useState<OutputLine[]>([]);
  const [running, setRunning] = useState(false);
  const [compiling, setCompiling] = useState(false);
  const [outputTab, setOutputTab] = useState<OutputTab>("output");
  const [diagram, setDiagram] = useState<DiagramResult | null>(null);
  const [diagramStale, setDiagramStale] = useState(false);
  const [diagnosticsStale, setDiagnosticsStale] = useState(false);
  const [reveal, setReveal] = useState<RevealTarget | null>(null);
  const [args, setArgs] = useState("");
  const [entry, setEntry] = useState("");
  const [notice, setNotice] = useState<Notice | null>(null);
  const [languages, setLanguages] = useState<LanguageInfo[]>([]);
  const [examples, setExamples] = useState<ExampleInfo[]>([]);
  const [confirmClose, setConfirmClose] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState<{
    path: string;
    name: string;
    unsaved: boolean;
  } | null>(null);
  const [designerOpen, setDesignerOpen] = useState(false);
  // Se lee una sola vez por instancia: el doble montaje de StrictMode no
  // debe perder la sesión que el efecto de persistencia aún no ha reescrito.
  const [initialSession] = useState(loadSession);
  const dirtyRef = useRef(dirty);
  dirtyRef.current = dirty;
  const runIdRef = useRef(0);
  // Época del proyecto: descarta resultados de compilación/diagrama viejos.
  const epochRef = useRef(0);
  // Contenido tal como está en disco: deshacer hasta él limpia el «sin guardar».
  const baselineRef = useRef<Map<string, string>>(new Map());

  function resetBaseline(files: SourceEntry[]) {
    baselineRef.current = new Map(files.map((file) => [file.path, file.content]));
  }
  const saveRef = useRef<() => void>(() => undefined);
  saveRef.current = () => void handleSave();

  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "s") {
        event.preventDefault();
        saveRef.current();
      }
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  useEffect(() => {
    let unwatch: (() => void) | undefined;
    let cancelled = false;
    void backend
      .watchCloseRequests(
        () => dirtyRef.current.size > 0,
        () => setConfirmClose(true),
      )
      .then((stop) => {
        if (cancelled) {
          stop();
        } else {
          unwatch = stop;
        }
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
      unwatch?.();
    };
  }, []);

  useEffect(() => {
    void backend
      .listLanguages()
      .then(setLanguages)
      .catch(() => undefined);
    void backend
      .listExamples()
      .then(setExamples)
      .catch(() => undefined);
  }, []);

  useEffect(() => {
    if (!notice || notice.kind === "error") return;
    const timer = setTimeout(() => setNotice(null), 4000);
    return () => clearTimeout(timer);
  }, [notice]);

  useEffect(() => {
    if (typeof initialSession.args === "string") setArgs(initialSession.args);
    if (typeof initialSession.entry === "string") setEntry(initialSession.entry);
    void backend
      .currentProject()
      .then(async (snapshot) => {
        if (!snapshot && typeof initialSession.root === "string" && initialSession.root) {
          snapshot = await backend.openProject(initialSession.root).catch(() => null);
        }
        if (!snapshot) return;
        resetBaseline(snapshot.files);
        setProject(snapshot);
        const active = snapshot.files.find((file) => file.path === initialSession.activePath);
        setActivePath(active?.path ?? snapshot.files[0]?.path ?? null);
      })
      .catch(() => undefined);
  }, [initialSession]);

  useEffect(() => {
    try {
      const session: Session = { root: project?.root ?? null, args, entry, activePath };
      localStorage.setItem(SESSION_KEY, JSON.stringify(session));
    } catch {
      // Almacenamiento no disponible: la sesión simplemente no persiste.
    }
  }, [project, args, entry, activePath]);

  const activeFile = project?.files.find((file) => file.path === activePath) ?? null;
  const language = languages.find((candidate) => candidate.id === project?.language);
  const extension = language?.extensions[0] ?? languages[0]?.extensions[0] ?? "";
  const compileLabel = language?.compileLabel ?? "Compilar";
  const entryLabel = language?.entryLabel ?? "Punto de entrada";
  const languageName = language?.name ?? "Java";

  function updateContent(path: string, content: string) {
    setProject((current) =>
      current
        ? {
            ...current,
            files: current.files.map((file) => (file.path === path ? { ...file, content } : file)),
          }
        : current,
    );
    setDirty((current) => {
      const next = new Set(current);
      if (content === baselineRef.current.get(path)) {
        next.delete(path);
      } else {
        next.add(path);
      }
      return next;
    });
    setDiagramStale(true);
    setDiagnosticsStale(true);
  }

  async function saveAll(): Promise<number> {
    if (!project) return 0;
    const pending = project.files.filter((file) => dirty.has(file.path));
    if (pending.length === 0) return 0;
    const saved: string[] = [];
    try {
      for (const file of pending) {
        const content = file.content;
        await backend.writeSource(file.path, content);
        baselineRef.current.set(file.path, content);
        saved.push(file.path);
      }
    } finally {
      if (saved.length > 0) {
        setDirty((current) => {
          const next = new Set(current);
          for (const path of saved) {
            next.delete(path);
          }
          return next;
        });
      }
    }
    return saved.length;
  }

  async function handleOpen() {
    try {
      const snapshot = await backend.selectProject();
      if (!snapshot) return;
      runIdRef.current += 1;
      epochRef.current += 1;
      setDesignerOpen(false);
      resetBaseline(snapshot.files);
      setProject(snapshot);
      setActivePath(snapshot.files[0]?.path ?? null);
      setDirty(new Set());
      setDiagnostics([]);
      setDiagnosticsStale(false);
      setLines([]);
      setDiagram(null);
      setDiagramStale(false);
      setReveal(null);
      setNotice(null);
    } catch (error) {
      setNotice({ kind: "error", message: messageOf(error) });
    }
  }

  async function handleExample(example: string) {
    try {
      const snapshot = await backend.loadExample(example);
      runIdRef.current += 1;
      epochRef.current += 1;
      setDesignerOpen(false);
      resetBaseline(snapshot.files);
      setProject(snapshot);
      setActivePath(snapshot.files[0]?.path ?? null);
      setDirty(new Set());
      setDiagnostics([]);
      setDiagnosticsStale(false);
      setLines([]);
      setDiagram(null);
      setDiagramStale(false);
      setReveal(null);
      setNotice(null);
    } catch (error) {
      setNotice({ kind: "error", message: messageOf(error) });
    }
  }

  async function handleSave() {
    try {
      const saved = await saveAll();
      setNotice(
        saved > 0
          ? { kind: "success", message: "Cambios guardados." }
          : { kind: "info", message: "No hay cambios que guardar." },
      );
    } catch (error) {
      setNotice({ kind: "error", message: messageOf(error) });
    }
  }

  async function handleCloseWithSave() {
    setConfirmClose(false);
    try {
      await saveAll();
      await backend.closeWindow();
    } catch (error) {
      setNotice({ kind: "error", message: messageOf(error) });
    }
  }

  async function handleCloseWithoutSave() {
    setConfirmClose(false);
    try {
      await backend.closeWindow();
    } catch (error) {
      setNotice({ kind: "error", message: messageOf(error) });
    }
  }

  async function handleCompile() {
    if (!project || compiling) return;
    const epoch = epochRef.current;
    setNotice(null);
    setCompiling(true);
    try {
      await saveAll();
      const result = await backend.compile();
      if (epochRef.current !== epoch) return;
      setDiagnostics(result.diagnostics);
      setDiagnosticsStale(false);
      if (result.success) {
        setOutputTab("output");
        setNotice({ kind: "success", message: "Compilación correcta." });
      } else {
        setOutputTab("problems");
        setNotice({ kind: "error", message: "La compilación tiene errores." });
      }
    } catch (error) {
      setNotice({ kind: "error", message: messageOf(error) });
    } finally {
      setCompiling(false);
    }
  }

  async function handleStop() {
    try {
      await backend.stopRun();
    } catch (error) {
      setNotice({ kind: "error", message: messageOf(error) });
    }
  }

  async function handleRun() {
    if (!project || running || compiling) return;
    runIdRef.current += 1;
    const runId = runIdRef.current;
    setNotice(null);
    setLines([]);
    setOutputTab("output");
    setRunning(true);
    try {
      await saveAll();
      const outcome = await backend.run(entry.trim() || null, splitArgs(args), (chunk) => {
        if (runIdRef.current !== runId) return;
        setLines((current) => appendOutputLine(current, chunk));
      });
      // Si el alumno abrió otro proyecto durante la ejecución, ni la salida
      // ni el aviso de la ejecución vieja pertenecen al proyecto nuevo.
      if (runIdRef.current !== runId) return;
      if (outcome.cancelled) {
        setNotice({ kind: "info", message: "Ejecución detenida." });
      } else if (outcome.timed_out) {
        setNotice({
          kind: "error",
          message: `El programa superó ${RUN_TIMEOUT_SECONDS} s y se detuvo.`,
        });
      } else if (outcome.exit_code === 0) {
        setNotice({ kind: "success", message: "El programa terminó correctamente." });
      } else {
        setNotice({
          kind: "error",
          message: `El programa terminó con código ${outcome.exit_code ?? "desconocido"}.`,
        });
      }
    } catch (error) {
      setNotice({ kind: "error", message: messageOf(error) });
    } finally {
      setRunning(false);
    }
  }

  async function handleDiagram() {
    if (!project) return;
    const epoch = epochRef.current;
    try {
      await saveAll();
      const result = await backend.classDiagram();
      if (epochRef.current !== epoch) return;
      setDiagram(result);
      setDiagramStale(false);
    } catch (error) {
      setNotice({ kind: "error", message: messageOf(error) });
    }
  }

  function handleSelect(className: string, line: number) {
    if (!project || !diagram) return;
    const model = diagram.classes.find((candidate) => candidate.name === className);
    if (!model) return;
    const file = project.files.find((candidate) => candidate.relative === model.file);
    if (!file) return;
    setActivePath(file.path);
    setReveal({ path: file.path, line, nonce: Date.now() });
  }

  function handleGenerated(entries: SourceEntry[]) {
    if (entries.length === 0) return;
    for (const entry of entries) {
      baselineRef.current.set(entry.path, entry.content);
    }
    setDirty((current) => {
      const next = new Set(current);
      for (const entry of entries) {
        next.delete(entry.path);
      }
      return next;
    });
    setProject((current) => {
      if (!current) return current;
      const byPath = new Map(current.files.map((file) => [file.path, file]));
      for (const entry of entries) {
        byPath.set(entry.path, entry);
      }
      return {
        ...current,
        files: Array.from(byPath.values()).sort((a, b) => a.relative.localeCompare(b.relative)),
      };
    });
    setActivePath(entries[0].path);
    setDiagramStale(true);
    setDiagnosticsStale(true);
  }

  async function handleRename(path: string, newName: string) {
    try {
      const entry = await backend.renameSource(path, newName);
      const current = project?.files.find((file) => file.path === path);
      const wasDirty = dirty.has(path);
      // El rename no guarda: si había ediciones en memoria, se conservan.
      const merged = wasDirty && current ? { ...entry, content: current.content } : entry;
      baselineRef.current.delete(path);
      baselineRef.current.set(entry.path, entry.content);
      setDirty((currentDirty) => {
        const next = new Set(currentDirty);
        next.delete(path);
        if (wasDirty) next.add(entry.path);
        return next;
      });
      setProject((currentProject) =>
        currentProject
          ? {
              ...currentProject,
              files: currentProject.files
                .map((file) => (file.path === path ? merged : file))
                .sort((a, b) => a.relative.localeCompare(b.relative)),
            }
          : currentProject,
      );
      if (activePath === path) setActivePath(entry.path);
      setDiagramStale(true);
      setDiagnosticsStale(true);
    } catch (error) {
      setNotice({ kind: "error", message: messageOf(error) });
    }
  }

  function requestDelete(path: string) {
    const file = project?.files.find((candidate) => candidate.path === path);
    if (!file) return;
    setConfirmDelete({ path, name: file.name, unsaved: dirty.has(path) });
  }

  async function handleDeleteConfirmed() {
    const target = confirmDelete;
    setConfirmDelete(null);
    if (!target) return;
    try {
      await backend.deleteSource(target.path);
      baselineRef.current.delete(target.path);
      setDirty((current) => {
        const next = new Set(current);
        next.delete(target.path);
        return next;
      });
      const remaining = (project?.files ?? []).filter((file) => file.path !== target.path);
      setProject((current) =>
        current
          ? { ...current, files: current.files.filter((file) => file.path !== target.path) }
          : current,
      );
      if (activePath === target.path) {
        setActivePath(remaining[0]?.path ?? null);
      }
      setDiagramStale(true);
      setDiagnosticsStale(true);
      setNotice({ kind: "info", message: `«${target.name}» eliminado.` });
    } catch (error) {
      setNotice({ kind: "error", message: messageOf(error) });
    }
  }

  async function handleCreate(name: string) {
    try {
      const file = await backend.createSource(name);
      baselineRef.current.set(file.path, file.content);
      setProject((current) =>
        current
          ? {
              ...current,
              files: [...current.files, file].sort((a, b) => a.relative.localeCompare(b.relative)),
            }
          : current,
      );
      setActivePath(file.path);
      setDiagramStale(true);
      setDiagnosticsStale(true);
    } catch (error) {
      setNotice({ kind: "error", message: messageOf(error) });
    }
  }

  return (
    <div className="app">
      <Toolbar
        project={project}
        examples={examples}
        running={running}
        compiling={compiling}
        compileLabel={compileLabel}
        entryLabel={entryLabel}
        args={args}
        entry={entry}
        onOpen={() => void handleOpen()}
        onExample={(example) => void handleExample(example)}
        onSave={() => void handleSave()}
        onCompile={() => void handleCompile()}
        onRun={() => void handleRun()}
        onStop={() => void handleStop()}
        onDiagram={() => void handleDiagram()}
        onDesigner={() => setDesignerOpen(true)}
        onArgsChange={setArgs}
        onEntryChange={setEntry}
      />

      <div className="workspace">
        <FileTree
          files={project?.files ?? []}
          activePath={activePath}
          dirty={dirty}
          extension={extension}
          onSelect={setActivePath}
          onCreate={(name) => void handleCreate(name)}
          onRename={(path, newName) => void handleRename(path, newName)}
          onDelete={requestDelete}
        />

        <main className="center">
          {activeFile ? (
            <CodeEditor
              key={activeFile.path}
              path={activeFile.path}
              name={activeFile.name}
              value={activeFile.content}
              reveal={reveal}
              onChange={(value) => updateContent(activeFile.path, value)}
            />
          ) : (
            <div className="empty">
              <p>Abre una carpeta con tus archivos {languageName} para empezar.</p>
              <div className="empty-actions">
                <button type="button" className="primary" onClick={() => void handleOpen()}>
                  Abrir carpeta
                </button>
                <button
                  type="button"
                  onClick={() => void handleExample(examples[0].id)}
                  disabled={examples.length === 0}
                >
                  Cargar ejemplo
                </button>
              </div>
            </div>
          )}

          <OutputPanel
            diagnostics={diagnostics}
            diagnosticsStale={diagnosticsStale}
            lines={lines}
            running={running}
            tab={outputTab}
            onTabChange={setOutputTab}
          />
        </main>

        {diagram && (
          <DiagramPanel
            chart={diagram.mermaid}
            classes={diagram.classes}
            stale={diagramStale}
            onSelect={handleSelect}
            onRefresh={() => void handleDiagram()}
            onClose={() => setDiagram(null)}
          />
        )}
      </div>

      {designerOpen && project && (
        <ClassDesigner
          project={project}
          onWritten={handleGenerated}
          onClose={() => setDesignerOpen(false)}
        />
      )}

      {notice && <div className={`notice ${notice.kind}`}>{notice.message}</div>}

      {confirmDelete && (
        <ConfirmDialog
          title="Eliminar archivo"
          message={
            `¿Eliminar «${confirmDelete.name}»? Esta acción no se puede deshacer.` +
            (confirmDelete.unsaved ? " Tiene cambios sin guardar que se perderán." : "")
          }
          confirmLabel="Eliminar"
          onConfirm={() => void handleDeleteConfirmed()}
          onCancel={() => setConfirmDelete(null)}
        />
      )}

      {confirmClose && (
        <CloseDialog
          onSave={() => void handleCloseWithSave()}
          onDiscard={() => void handleCloseWithoutSave()}
          onCancel={() => setConfirmClose(false)}
        />
      )}
    </div>
  );
}
