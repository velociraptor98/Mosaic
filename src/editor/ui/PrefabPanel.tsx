import { useState } from "react";
import {
  canInherit,
  getPath,
  resolvePrefab,
  variantDepth,
} from "../../shared/prefabs";
import { prefabUsage } from "../../shared/propagate";
import { exposureCatalog, partsOf, type ExposureEntry } from "../store/exposure";
import { prefabFilePath } from "../store/project";
import { useEditor, useScripts } from "./context";
import { Section } from "./Section";
import type { SceneObject } from "../../shared/types";

/**
 * The prefab parts of the Inspector:
 *
 *   - a prefab document open  -> its contents, its contract, its variants
 *   - an instance selected    -> what it inherits and what it overrides
 *
 * A plain object shows nothing here; promoting one is a button beside Delete.
 */

// ---------------------------------------------------------------- definition

export function DefinitionView() {
  const { store, workspace } = useEditor();
  useScripts(workspace.scripts);
  const doc = store.prefabDoc!;
  const resolved = store.prefabDocResolved();
  const [section, setSection] = useState<"contents" | "expose" | "variants">("contents");
  if (!resolved) return <div className="empty">This prefab has no definition to show.</div>;

  const usage = prefabUsage(store.project, doc.name);
  const total = usage.reduce((n, u) => n + u.count, 0);
  const catalog = exposureCatalog(resolved, doc.exposed);

  return (
    <div className="stack">
      <div className="kv">
        <span>File</span>
        <code>{prefabFilePath(doc.name, store.project.config.paths)}</code>
      </div>
      <div className="kv">
        <span>Instances</span>
        <code>
          {total} across {usage.length} scene(s)
        </code>
      </div>
      {doc.base && (
        <div className="kv">
          <span>Inherits</span>
          <code>{doc.base}</code>
        </div>
      )}

      <div className="segmented">
        {(["contents", "expose", "variants"] as const).map((id) => (
          <button
            key={id}
            className={section === id ? "active" : ""}
            onClick={() => setSection(id)}
          >
            {id === "expose" ? `Expose · ${doc.exposed.length}` : id}
          </button>
        ))}
      </div>

      {section === "contents" && <ContentsSection />}
      {section === "expose" && <ExposeSection catalog={catalog} />}
      {section === "variants" && <VariantsSection />}
    </div>
  );
}

/**
 * COMPOSE — composition IS the definition. Sprite, body, scripts and child
 * objects in one list, the same shape as a plain scene object, so nothing new
 * has to be learned to author a prefab.
 */
function ContentsSection() {
  const { store } = useEditor();
  const resolved = store.prefabDocResolved();
  const stage = store.prefabStage();
  if (!resolved) return null;
  const parts = partsOf(resolved.root);

  return (
    <>
      <div className="section-title">Parts</div>
      <div className="parts-list">
        {parts.map((part) => (
          <button
            key={part.lid}
            className={`part-row ${store.view.selection.includes(part.lid) ? "active" : ""}`}
            style={{ paddingLeft: 8 + part.depth * 14 }}
            onClick={() => store.setSelection([part.lid])}
          >
            <span className="glyph">{part.depth === 0 ? "◆" : part.kind === "nested prefab" ? "⬡" : "▦"}</span>
            <span className="name">{part.name}</span>
            <span className="meta">{part.detail}</span>
          </button>
        ))}
      </div>

      {stage && (
        <>
          <div className="section-title">Definition-only</div>
          <div className="readout">
            <span>
              bounds {Math.round(stage.bounds.width)} × {Math.round(stage.bounds.height)}
            </span>
            <span>
              origin {resolved.root.originX} / {resolved.root.originY}
            </span>
            {resolved.root.body && (
              <span>
                body{" "}
                {resolved.root.body.shape === "circle"
                  ? `r${resolved.root.body.radius}`
                  : `${resolved.root.body.width} × ${resolved.root.body.height}`}
              </span>
            )}
          </div>
        </>
      )}

    </>
  );
}

/**
 * EXPOSE — decide what an instance may change.
 *
 * Not every value should be per-copy. Checking a field publishes it to
 * instances; unchecked fields stay locked to the definition and never appear
 * in a level inspector. This is the contract that keeps fifty slimes from
 * drifting into fifty different objects.
 */
function ExposeSection({ catalog }: { catalog: ExposureEntry[] }) {
  const { store } = useEditor();
  const doc = store.prefabDoc!;
  const [confirming, setConfirming] = useState<{
    path: string;
    count: number;
    scenes: string[];
  } | null>(null);

  const toggle = (entry: ExposureEntry) => {
    const on = doc.exposed.includes(entry.path);
    if (!on) return store.toggleExposed(entry.path);
    // Unexposing drops overrides. Say how many, and where, before it happens.
    const impact = store.unexposeImpact(entry.path);
    if (!impact.count) return store.toggleExposed(entry.path);
    setConfirming({ path: entry.path, count: impact.count, scenes: impact.scenes });
  };

  return (
    <>
      <div className="section-title">
        Instance-editable fields
        <span className="count">
          {doc.exposed.length} of {catalog.length} exposed
        </span>
      </div>

      <div className="expose-list">
        {catalog.map((entry) => {
          const on = doc.exposed.includes(entry.path);
          return (
            <label
              key={entry.path}
              className={`expose-row ${on ? "on" : ""} ${entry.orphaned ? "orphaned" : ""}`}
            >
              <input type="checkbox" checked={on} onChange={() => toggle(entry)} />
              <span className="expose-name">
                <strong>{entry.label}</strong>
                <em>{entry.from}</em>
              </span>
              <code className={`expose-value ${on ? "on" : ""}`}>
                {entry.value === undefined ? "—" : JSON.stringify(entry.value)}
              </code>
            </label>
          );
        })}
      </div>

      {confirming && (
        <div className="banner warn confirm">
          <strong>
            {confirming.count} instance(s) override <code>{confirming.path}</code>.
          </strong>
          <span>
            Unexposing it drops those overrides in {confirming.scenes.join(", ")} — they cannot be
            kept, because a level inspector would have no row to show them in.
          </span>
          <div className="row">
            <button className="ghost" onClick={() => setConfirming(null)}>
              Keep it exposed
            </button>
            <button
              className="danger"
              onClick={() => {
                store.toggleExposed(confirming.path);
                setConfirming(null);
              }}
            >
              Unexpose and drop {confirming.count}
            </button>
          </div>
        </div>
      )}
    </>
  );
}

/**
 * VARIANTS — a variant inherits everything and states only its differences:
 * three fields, not a second copy of the object.
 */
function VariantsSection() {
  const { store } = useEditor();
  const doc = store.prefabDoc!;
  const [name, setName] = useState("");
  const variants = store.variantsOf(doc.name);
  const def = store.prefabDocDef();
  const depth = variantDepth(store.project, doc.name);
  const allowed = canInherit(store.project, doc.name);

  return (
    <>
      {doc.base && (
        <>
          <div className="section-title">What {doc.name} claims for itself</div>
          {Object.entries(def?.diff ?? {}).length === 0 ? (
            <div className="hint">No overrides.</div>
          ) : (
            Object.entries(def?.diff ?? {}).map(([path, value]) => (
              <div key={path} className="override-row">
                <code>{path}</code>
                <span>{JSON.stringify(value)}</span>
                <span className="muted">
                  base {JSON.stringify(getPath(resolvePrefab(store.project, doc.base!)?.root, path))}
                </span>
                <button
                  className="mini"
                  title="Drop this claim so the base's value flows through again"
                  onClick={() => store.clearVariantDiff(doc.name, path)}
                >
                  ⟲
                </button>
              </div>
            ))
          )}
        </>
      )}

      <div className="section-title">Variants of {doc.name}</div>
      {variants.length === 0 && <div className="hint">No variants yet.</div>}
      {variants.map((variant) => (
        <div key={variant.name} className="variant-row">
          <span className="glyph">◈</span>
          <span className="name">{variant.name}</span>
          <span className="meta">
            {Object.keys(variant.diff ?? {}).length} field(s) differ
            {variant.base !== doc.name ? ` · via ${variant.base}` : ""}
          </span>
          <button className="mini" onClick={() => store.openPrefab(variant.name)}>
            edit
          </button>
        </div>
      ))}

      <div className="section-title">New variant</div>
      {allowed ? (
        <div className="row">
          <input
            value={name}
            placeholder={`${doc.name}_Big`}
            onChange={(e) => setName(e.target.value)}
          />
          <button
            className="ghost"
            disabled={!name.trim()}
            onClick={() => {
              if (store.createVariant(doc.name, name.trim())) setName("");
            }}
          >
            Create
          </button>
        </div>
      ) : (
        <div className="banner warn">
          {doc.name} is already {depth} level(s) deep. A variant of a variant is allowed; a variant
          of that is not — past two levels nobody can say what a value came from.
        </div>
      )}
    </>
  );
}

// ------------------------------------------------------------------ instance

/**
 * PLACE — what a level may say about one copy. Only exposed fields are
 * editable here; everything else is edited in the prefab document.
 */
/** What an instance inherits and what it overrides. Nothing for a plain object. */
export function PrefabSection({ obj }: { obj: SceneObject }) {
  const { store } = useEditor();
  if (!obj.prefab) return null;
  const prefab = resolvePrefab(store.project, obj.prefab);
  const overrides = Object.entries(obj.overrides ?? {});

  if (!prefab) {
    return (
      <Section id="prefab" title="Prefab">
        <div className="banner error">
          <code>{obj.prefab}</code> is missing. Its overrides are kept.
        </div>
        {overrides.map(([path, value]) => (
          <div key={path} className="override-row">
            <code>{path}</code>
            <span>{JSON.stringify(value)}</span>
          </div>
        ))}
        <button className="ghost" onClick={() => store.unpackInstance(obj.id)}>
          Unpack into a plain object
        </button>
      </Section>
    );
  }

  const usage = prefabUsage(store.project, prefab.chain[0]);
  const total = usage.reduce((n, u) => n + u.count, 0);

  return (
    <Section
      id="prefab"
      title="Prefab"
      aside={
        <button className="mini add" title="Edit the definition" onClick={() => store.openPrefab(prefab.name)}>
          Edit ◆
        </button>
      }
    >
      <div className="kv">
        <span>File</span>
        <code title={`${total} instance(s) in ${usage.length} scene(s)`}>
          {prefabFilePath(prefab.name, store.project.config.paths)}
        </code>
      </div>
      {prefab.chain.length > 1 && (
        <div className="kv">
          <span>Inherits</span>
          <code>{prefab.chain.join(" → ")}</code>
        </div>
      )}
      {overrides.map(([path, value]) => (
        <div key={path} className="override-row">
          <code>{path}</code>
          <span>{JSON.stringify(value)}</span>
          <span className="muted">was {JSON.stringify(getPath(prefab.root, path))}</span>
          <button
            className="mini"
            title="Revert to the definition's value"
            onClick={() => store.revertOverride(obj.id, path)}
          >
            ⟲
          </button>
        </div>
      ))}
      <div className="row">
        <button
          className="ghost"
          disabled={!overrides.length}
          title={`Writes the overrides into the definition — ${total} instance(s) in ${usage.length} scene(s)`}
          onClick={() => store.applyInstanceToPrefab(obj.id)}
        >
          Apply to {prefab.base ? "variant" : "prefab"}
        </button>
        <button className="ghost" onClick={() => store.unpackInstance(obj.id)}>
          Unpack
        </button>
      </div>
    </Section>
  );
}
