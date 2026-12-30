use std::path::Path;
use std::sync::OnceLock;

use walkdir::WalkDir;

use super::adapter::LanguageAdapter;
use crate::adapters::java::JavaAdapter;
use crate::adapters::kotlin::KotlinAdapter;
use crate::adapters::python::PythonAdapter;

static ADAPTERS: OnceLock<Vec<Box<dyn LanguageAdapter>>> = OnceLock::new();

fn adapters() -> &'static [Box<dyn LanguageAdapter>] {
    ADAPTERS.get_or_init(|| {
        vec![
            Box::new(JavaAdapter::new()),
            Box::new(PythonAdapter::new()),
            Box::new(KotlinAdapter::new()),
        ]
    })
}

pub fn all() -> &'static [Box<dyn LanguageAdapter>] {
    adapters()
}

pub fn for_extension(name: &str) -> Option<&'static dyn LanguageAdapter> {
    adapters()
        .iter()
        .map(AsRef::as_ref)
        .find(|adapter| adapter.accepts(name))
}

pub fn detected(root: &Path) -> Option<&'static dyn LanguageAdapter> {
    // Un solo paseo contando por adaptador, con los mismos directorios
    // ignorados que Project::load: node_modules o target no deben decidir
    // el lenguaje del proyecto.
    let mut counts = vec![0usize; adapters().len()];
    // Sin límite de profundidad arbitrario: la detección debe ver exactamente
    // los mismos archivos que Project::load.
    for entry in WalkDir::new(root)
        .into_iter()
        .filter_entry(|entry| entry.depth() == 0 || !super::project::is_ignored_dir(entry))
        .filter_map(Result::ok)
    {
        if !entry.file_type().is_file() {
            continue;
        }
        let Some(extension) = entry.path().extension().and_then(|value| value.to_str()) else {
            continue;
        };
        for (index, adapter) in adapters().iter().enumerate() {
            if adapter
                .extensions()
                .iter()
                .any(|allowed| allowed.eq_ignore_ascii_case(extension))
            {
                counts[index] += 1;
            }
        }
    }
    let mut best: Option<(&'static dyn LanguageAdapter, usize)> = None;
    for (adapter, count) in adapters().iter().zip(counts) {
        if count > 0 && best.is_none_or(|(_, previous)| count > previous) {
            best = Some((adapter.as_ref(), count));
        }
    }
    best.map(|(adapter, _)| adapter)
}

pub fn for_project(root: &Path) -> Option<&'static dyn LanguageAdapter> {
    detected(root).or_else(|| {
        adapters()
            .iter()
            .find(|adapter| adapter.id() == "java")
            .map(AsRef::as_ref)
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn finds_adapters_by_file_extension() {
        assert_eq!(
            for_extension("Main.java").map(|adapter| adapter.id()),
            Some("java")
        );
        assert_eq!(
            for_extension("app.PY").map(|adapter| adapter.id()),
            Some("python")
        );
        assert_eq!(
            for_extension("App.kt").map(|adapter| adapter.id()),
            Some("kotlin")
        );
        assert_eq!(for_extension("script.rb").map(|adapter| adapter.id()), None);
        assert_eq!(
            for_extension("sinextension").map(|adapter| adapter.id()),
            None
        );
    }

    #[test]
    fn detects_nothing_in_an_empty_folder_but_for_project_falls_back_to_java() {
        let root = std::env::temp_dir().join(format!("idecode-registry-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        std::fs::create_dir_all(&root).unwrap();

        assert!(detected(&root).is_none());
        assert_eq!(for_project(&root).map(|adapter| adapter.id()), Some("java"));

        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn detection_ignores_generated_and_hidden_directories() {
        let root = std::env::temp_dir().join(format!("idecode-registry-nm-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        std::fs::create_dir_all(root.join("node_modules").join("pkg")).unwrap();
        std::fs::create_dir_all(root.join(".git")).unwrap();
        std::fs::write(root.join("Main.java"), "class Main {}").unwrap();
        for index in 0..3 {
            std::fs::write(
                root.join("node_modules")
                    .join("pkg")
                    .join(format!("m{index}.py")),
                "x = 1\n",
            )
            .unwrap();
        }
        std::fs::write(root.join(".git").join("hook.py"), "x = 1\n").unwrap();

        assert_eq!(detected(&root).map(|adapter| adapter.id()), Some("java"));

        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn detection_sees_sources_at_any_depth_like_load_does() {
        let root =
            std::env::temp_dir().join(format!("idecode-registry-depth-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        let mut deep = root.clone();
        for level in 0..8 {
            deep = deep.join(format!("n{level}"));
        }
        std::fs::create_dir_all(&deep).unwrap();
        std::fs::write(deep.join("App.java"), "class App {}").unwrap();

        assert_eq!(detected(&root).map(|adapter| adapter.id()), Some("java"));
        let project = crate::core::project::Project::load(&root, &["java"]).unwrap();
        assert_eq!(project.sources.len(), 1);

        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn detects_the_predominant_language() {
        let root =
            std::env::temp_dir().join(format!("idecode-registry-mix-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        std::fs::create_dir_all(&root).unwrap();
        std::fs::write(root.join("a.py"), "x = 1\n").unwrap();
        std::fs::write(root.join("b.py"), "y = 2\n").unwrap();
        std::fs::write(root.join("C.java"), "class C {}").unwrap();

        assert_eq!(detected(&root).map(|adapter| adapter.id()), Some("python"));

        let _ = std::fs::remove_dir_all(&root);
    }
}
