/*
 * ChatGPT Conversation Toolkit - Storage utilities
 */
const getExtensionStorageArea = () =>
  typeof chrome !== "undefined" && chrome?.storage?.local ? chrome.storage.local : null;

const saveMinimizedPosition = (position) => {
  try {
    localStorage.setItem(POSITION_KEY, JSON.stringify(position));
  } catch (error) {
    // Ignore storage write failures.
  }
};

const saveTimelineVisibility = (visible) => {
  try {
    localStorage.setItem(TIMELINE_VISIBLE_KEY, visible ? "1" : "0");
  } catch (error) {
    // Ignore storage write failures.
  }
};

const saveTimelinePosition = (position) => {
  try {
    localStorage.setItem(TIMELINE_POSITION_KEY, JSON.stringify(position));
  } catch (error) {
    // Ignore storage write failures.
  }
};

const loadTimelineVisibility = () => {
  try {
    const stored = localStorage.getItem(TIMELINE_VISIBLE_KEY);
    if (stored === null) {
      return false;
    }
    return stored === "1" || stored === "true";
  } catch (error) {
    return false;
  }
};

const saveToolbarMinimizedState = (isMinimized) => {
  try {
    localStorage.setItem(TOOLBAR_MINIMIZED_KEY, isMinimized ? "1" : "0");
  } catch (error) {
    // Ignore storage write failures.
  }
};

const loadToolbarMinimizedState = () => {
  try {
    const stored = localStorage.getItem(TOOLBAR_MINIMIZED_KEY);
    if (stored === null) {
      return false;
    }
    return stored === "1" || stored === "true";
  } catch (error) {
    return false;
  }
};

const loadTimelinePosition = () => {
  try {
    const stored = localStorage.getItem(TIMELINE_POSITION_KEY);
    if (!stored) {
      return null;
    }
    const parsed = JSON.parse(stored);
    const left = Number(parsed?.left);
    const top = Number(parsed?.top);
    if (!Number.isFinite(left) || !Number.isFinite(top)) {
      return null;
    }
    return { left, top };
  } catch (error) {
    return null;
  }
};

const loadMinimizedPosition = () => {
  const stored = localStorage.getItem(POSITION_KEY);
  if (!stored) {
    return null;
  }
  try {
    return JSON.parse(stored);
  } catch (error) {
    return null;
  }
};

const clearLegacyPageStorage = (key) => {
  try {
    localStorage.removeItem(key);
  } catch (error) {
    // Ignore storage cleanup failures.
  }
};

const readLegacyPageSnapshot = (key) => {
  try {
    const stored = localStorage.getItem(key);
    if (stored === null) {
      return null;
    }
    const parsed = JSON.parse(stored);
    return { value: parsed };
  } catch (error) {
    clearLegacyPageStorage(key);
    return null;
  }
};

const saveExtensionSnapshot = (key, snapshot) => {
  const storageArea = getExtensionStorageArea();
  if (!storageArea) {
    return;
  }
  try {
    storageArea.set({ [key]: snapshot }, () => {
      void chrome?.runtime?.lastError;
    });
  } catch (error) {
    // Ignore storage write failures.
  }
};

const loadExtensionSnapshotWithLegacyMigration = (storageKey, legacyKey) =>
  new Promise((resolve) => {
    const storageArea = getExtensionStorageArea();
    if (!storageArea) {
      resolve(null);
      return;
    }

    try {
      storageArea.get([storageKey], (result) => {
        if (chrome?.runtime?.lastError) {
          resolve(null);
          return;
        }
        const stored = result?.[storageKey];
        if (stored !== undefined && stored !== null && stored !== "") {
          clearLegacyPageStorage(legacyKey);
          resolve(stored);
          return;
        }
        const legacy = readLegacyPageSnapshot(legacyKey);
        if (!legacy) {
          clearLegacyPageStorage(legacyKey);
          resolve(null);
          return;
        }
        storageArea.set({ [storageKey]: legacy.value }, () => {
          if (!chrome?.runtime?.lastError) {
            clearLegacyPageStorage(legacyKey);
          }
          resolve(legacy.value);
        });
      });
    } catch (error) {
      resolve(null);
    }
  });

const saveFolderSnapshot = (snapshot) => {
  saveExtensionSnapshot(FOLDER_STORAGE_KEY, snapshot);
};

const loadFolderSnapshotFromExtension = () =>
  loadExtensionSnapshotWithLegacyMigration(
    FOLDER_STORAGE_KEY,
    FOLDER_LOCAL_FALLBACK_KEY,
  );

const saveCollapseMemorySnapshot = (snapshot) => {
  saveExtensionSnapshot(COLLAPSE_MEMORY_STORAGE_KEY, snapshot);
};

const loadCollapseMemorySnapshotFromExtension = () =>
  loadExtensionSnapshotWithLegacyMigration(
    COLLAPSE_MEMORY_STORAGE_KEY,
    COLLAPSE_MEMORY_LOCAL_FALLBACK_KEY,
  );


