import { useEffect, useRef, useState } from 'react';
import * as THREE from 'three';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import type { HangarBlueprint, HangarState, HangarTemplateId, MountSlot, PartKind } from './shared/hangar';
import {
  HANGAR_MAX_SHIPS,
  HANGAR_NAME_MAX,
  HANGAR_NAME_MIN,
  MOUNT_SLOTS,
  PART_CATALOG,
  SLOT_LABELS,
  TEMPLATE_IDS,
  TEMPLATES,
  canAddPart,
  partMass,
  partSpec,
  templateSpec,
  validateBlueprint,
} from './shared/hangar';
import { blueprintShipDef, buildCustomShipModel } from './game/customHull';
import { blueprintThumbnail, hangarThumbnails } from './partPreview';
import type { HangarThumbnails } from './partPreview';
import { newBlueprintDraft } from './hangarStore';

/** Small live preview of a blueprint, using the exact hull the game flies. */
function CustomShipPreview({ blueprint }: { blueprint: HangarBlueprint }) {
  const hostRef = useRef<HTMLDivElement>(null);
  const holderRef = useRef<THREE.Group | null>(null);

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    let renderer: THREE.WebGLRenderer;
    try {
      renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, powerPreference: 'low-power' });
    } catch {
      return;
    }
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.6));
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.05;
    renderer.setClearColor(0x000000, 0);
    renderer.domElement.className = 'hangar-stage-canvas';
    host.appendChild(renderer.domElement);

    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(34, 1, 0.1, 80);
    camera.position.set(5.2, 2.4, -6.4);
    camera.lookAt(0, -0.2, 0);
    scene.add(new THREE.HemisphereLight(0xa9d9ff, 0x050a12, 0.9));
    const key = new THREE.DirectionalLight(0xdff2ff, 2.4);
    key.position.set(4, 6, -5);
    scene.add(key);
    const rim = new THREE.DirectionalLight(0xffffff, 1.7);
    rim.position.set(-4, 3, 4);
    scene.add(rim);
    const accent = new THREE.PointLight(0x67e8f9, 10, 12, 2);
    accent.position.set(2, 0.4, 3);
    scene.add(accent);

    const holder = new THREE.Group();
    scene.add(holder);
    holderRef.current = holder;

    const pmrem = new THREE.PMREMGenerator(renderer);
    const env = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
    scene.environment = env;
    scene.environmentIntensity = 0.9;
    pmrem.dispose();

    const resize = () => {
      const width = host.clientWidth;
      const height = host.clientHeight;
      if (!width || !height) return;
      renderer.setSize(width, height, false);
      camera.aspect = width / height;
      camera.updateProjectionMatrix();
    };
    const observer = new ResizeObserver(resize);
    observer.observe(host);
    resize();

    let elapsed = 0;
    let last = 0;
    let raf = 0;
    const loop = (now: number) => {
      raf = requestAnimationFrame(loop);
      if (document.hidden || host.clientWidth === 0) return;
      if (now - last < 32) return;
      const dt = last ? Math.min((now - last) / 1000, 0.05) : 1 / 60;
      last = now;
      elapsed += dt;
      holder.rotation.y = 0.5 + Math.sin(elapsed * 0.35) * 0.5;
      renderer.render(scene, camera);
    };
    raf = requestAnimationFrame(loop);

    return () => {
      cancelAnimationFrame(raf);
      observer.disconnect();
      env.dispose();
      holder.clear();
      renderer.dispose();
      renderer.forceContextLoss();
      renderer.domElement.remove();
      holderRef.current = null;
    };
  }, []);

  useEffect(() => {
    const holder = holderRef.current;
    if (!holder) return;
    const def = blueprintShipDef(blueprint);
    const model = buildCustomShipModel(blueprint, def);
    const box = new THREE.Box3().setFromObject(model);
    const center = box.getCenter(new THREE.Vector3());
    const radius = Math.max(box.getSize(new THREE.Vector3()).length() * 0.5, 0.001);
    model.position.sub(center);
    const wrapper = new THREE.Group();
    wrapper.add(model);
    wrapper.scale.setScalar(2.4 / radius);
    holder.add(wrapper);
    return () => {
      holder.remove(wrapper);
      wrapper.traverse((obj) => {
        const mesh = obj as THREE.Mesh;
        mesh.geometry?.dispose();
        const material = mesh.material;
        if (Array.isArray(material)) material.forEach((entry) => entry.dispose());
        else material?.dispose();
      });
    };
  }, [blueprint]);

  return <div className="hangar-stage" ref={hostRef} aria-hidden />;
}

function hex(value: number): string {
  return `#${value.toString(16).padStart(6, '0')}`;
}

interface HangarBuilderProps {
  open: boolean;
  onClose: () => void;
  state: HangarState;
  pilotName: string;
  source: 'reddit' | 'local';
  onSave: (state: HangarState) => Promise<void>;
  onEquip: (blueprint: HangarBlueprint | null) => void;
  busy: boolean;
}

/**
 * Hangar builder: pick a template, bolt parts onto hardpoints under the lift
 * budget rules, name the hull and save it to the player's account.
 */
export function HangarBuilder({ open, onClose, state, pilotName, source, onSave, onEquip, busy }: HangarBuilderProps) {
  const [draft, setDraft] = useState<HangarBlueprint | null>(null);
  const [slot, setSlot] = useState<MountSlot>('nose');
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  // Miniaturas 3D de piezas y cascos: se generan una vez y se cachean.
  const [thumbs, setThumbs] = useState<HangarThumbnails | null>(null);
  // Retratos de las naves guardadas: el casco real, no la plantilla vacía.
  const [shipArt, setShipArt] = useState<Record<string, string>>({});
  // Nombre que se pide al guardar (null = diálogo cerrado). Con shipId renombra una nave existente.
  const [namePrompt, setNamePrompt] = useState<{ value: string; shipId: string | null } | null>(null);

  useEffect(() => {
    if (!open || thumbs) return;
    // Fuera del primer frame: el modal abre al instante y las miniaturas llegan después.
    const timer = window.setTimeout(() => setThumbs(hangarThumbnails()), 40);
    return () => window.clearTimeout(timer);
  }, [open, thumbs]);

  useEffect(() => {
    if (!open) {
      setDraft(null);
      setError(null);
      setNamePrompt(null);
    }
  }, [open]);

  useEffect(() => {
    if (!open || draft) return;
    // Después del primer pintado: la lista aparece al instante y los retratos llegan enseguida.
    const timer = window.setTimeout(() => {
      const next: Record<string, string> = {};
      for (const ship of state.ships) {
        const url = blueprintThumbnail(ship);
        if (url) next[ship.id] = url;
      }
      setShipArt(next);
    }, 60);
    return () => window.clearTimeout(timer);
  }, [open, draft, state.ships]);

  if (!open) return null;

  const startDraft = (template: HangarTemplateId) => {
    const spec = TEMPLATES[template];
    // Sin nombre por defecto: se pide al guardar.
    setDraft({ ...newBlueprintDraft(template, ''), paint: { hull: spec.hull, accent: spec.accent } });
    setSlot('nose');
    setError(null);
  };

  const patch = (change: Partial<HangarBlueprint>) => setDraft((current) => (current ? { ...current, ...change } : current));

  const mount = (kind: PartKind) => {
    if (!draft) return;
    const violation = canAddPart(draft, kind, slot);
    if (violation) {
      setError(violation.message);
      return;
    }
    setError(null);
    patch({ parts: [...draft.parts, { kind, slot }], updatedAt: Date.now() });
  };

  const unmount = (target: MountSlot) => {
    if (!draft) return;
    patch({ parts: draft.parts.filter((part) => part.slot !== target), updatedAt: Date.now() });
    setError(null);
  };

  const cleanName = (value: string) => value.trim().replace(/\s+/g, ' ').slice(0, HANGAR_NAME_MAX);

  const save = async (rawName: string) => {
    if (!draft) return;
    const name = cleanName(rawName);
    if (name.length < HANGAR_NAME_MIN) {
      setError(`Give this hull a name of at least ${HANGAR_NAME_MIN} characters.`);
      return;
    }
    const result = validateBlueprint({ ...draft, name, updatedAt: Date.now() });
    if (!result.ok) {
      setError(result.error);
      return;
    }
    const isNew = !state.ships.some((ship) => ship.id === result.blueprint.id);
    if (isNew && state.ships.length >= HANGAR_MAX_SHIPS) {
      setError(`Your account holds ${HANGAR_MAX_SHIPS} ships. Remove one first.`);
      return;
    }
    setSaving(true);
    setError(null);
    try {
      // Newest first: a freshly saved hull sits at the front of the hangar list.
      const ships = [result.blueprint, ...state.ships.filter((ship) => ship.id !== result.blueprint.id)];
      await onSave({ ships, activeId: result.blueprint.id });
      setDraft(null);
      setNamePrompt(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save this ship.');
    } finally {
      setSaving(false);
    }
  };

  const template = draft ? templateSpec(draft.template) : null;
  const mass = draft ? partMass(draft.parts) : 0;
  const def = draft ? blueprintShipDef(draft) : null;

  /** Cierra el menú de tres puntos de la tarjeta tras elegir una acción. */
  const closeMenu = (event: { currentTarget: HTMLElement }) => {
    const menu = event.currentTarget.closest('details');
    if (menu instanceof HTMLDetailsElement) menu.open = false;
  };

  /** Guarda el nombre pedido: renombra una nave de la lista o guarda el borrador. */
  const commitName = async () => {
    if (!namePrompt) return;
    const name = cleanName(namePrompt.value);
    if (name.length < HANGAR_NAME_MIN) {
      setError(`Give this hull a name of at least ${HANGAR_NAME_MIN} characters.`);
      return;
    }
    if (!namePrompt.shipId) {
      await save(name);
      return;
    }
    const target = state.ships.find((ship) => ship.id === namePrompt.shipId);
    if (!target) {
      setNamePrompt(null);
      return;
    }
    setSaving(true);
    setError(null);
    try {
      await onSave({
        ships: state.ships.map((ship) => (ship.id === target.id ? { ...ship, name, updatedAt: Date.now() } : ship)),
        activeId: state.activeId,
      });
      setNamePrompt(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not rename this ship.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="modal-overlay" onClick={onClose}>
      <div
        className="modal hangar-card"
        role="dialog"
        aria-modal="true"
        aria-label="Hangar builder"
        onClick={(event) => event.stopPropagation()}
      >
        <div className="modal-head">
          <div>
            <h2>Hangar</h2>
            <p className="modal-sub">
              {source === 'reddit'
                ? `Saved to u/${pilotName} — your hulls follow your Reddit account.`
                : 'Saved on this device. Play inside Reddit to keep hulls on your account.'}
            </p>
          </div>
          <button className="modal-x" onClick={onClose} aria-label="Close">
            ×
          </button>
        </div>

        {!draft ? (
          <div className="hangar-list">
            <div className="hangar-list-head">
              <div>
                <span className="hangar-kicker">Your hangar</span>
                <h3>
                  {state.ships.length
                    ? `${state.ships.length} / ${HANGAR_MAX_SHIPS} hulls`
                    : 'No hulls yet'}
                </h3>
              </div>
              <p>
                {state.ships.length
                  ? 'Newest hulls appear first. Equip one before you launch or host a match.'
                  : 'Build your first custom fighter: pick a frame, mount modules and paint it.'}
              </p>
            </div>
            <div className="hangar-grid">
              {state.ships.map((ship) => (
                <div key={ship.id} className={`hangar-ship ${state.activeId === ship.id ? 'is-active' : ''}`}>
                  <details className="hangar-ship-menu">
                    <summary aria-label={`Options for ${ship.name}`} title="Ship options">
                      ···
                    </summary>
                    <div className="hangar-ship-menu-list">
                      <button
                        disabled={state.activeId === ship.id}
                        onClick={(event) => {
                          closeMenu(event);
                          onEquip(ship);
                        }}
                      >
                        {state.activeId === ship.id ? 'Equipped' : 'Equip'}
                      </button>
                      <button
                        onClick={(event) => {
                          closeMenu(event);
                          setDraft({ ...ship, updatedAt: Date.now() });
                          setSlot('nose');
                          setError(null);
                        }}
                      >
                        Edit
                      </button>
                      <button
                        onClick={(event) => {
                          closeMenu(event);
                          setNamePrompt({ value: ship.name, shipId: ship.id });
                        }}
                      >
                        Rename
                      </button>
                      <button
                        className="is-danger"
                        onClick={(event) => {
                          closeMenu(event);
                          void onSave({
                            ships: state.ships.filter((item) => item.id !== ship.id),
                            activeId: state.activeId === ship.id ? null : state.activeId,
                          });
                          if (state.activeId === ship.id) onEquip(null);
                        }}
                      >
                        Delete
                      </button>
                    </div>
                  </details>
                  <span className="hangar-ship-art">
                    {(shipArt[ship.id] ?? thumbs?.templates[ship.template]) && (
                      <img
                        src={shipArt[ship.id] ?? thumbs?.templates[ship.template]}
                        alt={`${ship.name} preview`}
                        draggable={false}
                      />
                    )}
                  </span>
                  <span className="hangar-ship-role">{templateSpec(ship.template).role}</span>
                  <b>{ship.name}</b>
                  <em>
                    {templateSpec(ship.template).label} · {ship.parts.length} modules
                  </em>
                  {state.activeId === ship.id && <span className="hangar-ship-badge">Equipped</span>}
                </div>
              ))}

              <button className="hangar-new" onClick={() => startDraft('vanguard')} disabled={state.ships.length >= HANGAR_MAX_SHIPS}>
                <span className="hangar-plus">+</span>
                <b>Create a new ship</b>
                <em>{state.ships.length}/{HANGAR_MAX_SHIPS} slots used</em>
              </button>
            </div>
            <p className="modal-foot">Build a hull, then equip it in the hangar before you launch or host a match.</p>
          </div>
        ) : (
          <div className="hangar-editor">
            <div className="hangar-editor-head">
              <div>
                <span className="hangar-kicker">Hull editor</span>
                <h3>{draft.name.trim() || 'Untitled hull'}</h3>
                <em>
                  {template?.label} · {template?.role}
                </em>
              </div>
              <span
                className={`hangar-budget ${mass > (template?.massBudget ?? 1) * 0.85 ? 'is-warn' : ''}`}
              >
                Lift {mass.toFixed(1)} / {template?.massBudget}
              </span>
            </div>

            <div className="hangar-controls">
              <div className="hangar-field">
                <span>Frame</span>
                <div className="hangar-templates">
                  {TEMPLATE_IDS.map((id) => {
                    const art = thumbs?.templates[id];
                    return (
                      <button
                        key={id}
                        className={`hangar-template ${draft.template === id ? 'is-active' : ''}`}
                        disabled={draft.parts.length > 0 && draft.template !== id}
                        onClick={() =>
                          patch({
                            template: id,
                            paint: { hull: TEMPLATES[id].hull, accent: TEMPLATES[id].accent },
                          })
                        }
                      >
                        <span className="hangar-template-art">
                          {art ? <img src={art} alt="" draggable={false} /> : null}
                        </span>
                        <b>{TEMPLATES[id].label}</b>
                        <em>
                          {TEMPLATES[id].role} · {TEMPLATES[id].massBudget} lift
                        </em>
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="hangar-field">
                <span>Paint</span>
                <div className="hangar-paint">
                  <input
                    type="color"
                    value={hex(draft.paint.hull)}
                    aria-label="Hull colour"
                    onChange={(event) =>
                      patch({ paint: { ...draft.paint, hull: parseInt(event.target.value.slice(1), 16) } })
                    }
                  />
                  <input
                    type="color"
                    value={hex(draft.paint.accent)}
                    aria-label="Accent colour"
                    onChange={(event) =>
                      patch({ paint: { ...draft.paint, accent: parseInt(event.target.value.slice(1), 16) } })
                    }
                  />
                </div>
              </div>

              <div className={`hangar-mass ${mass > (template?.massBudget ?? 1) * 0.85 ? 'is-warn' : ''}`}>
                <span>
                  Lift {mass.toFixed(1)} / {template?.massBudget}
                </span>
                <div className="meter">
                  <i
                    className="meter-fill"
                    style={{ width: `${Math.min(100, (mass / (template?.massBudget ?? 1)) * 100)}%` }}
                  />
                </div>
              </div>
            </div>

            <div className="hangar-slots">
              <div className="hangar-slots-head">
                <span>1 · Choose a hardpoint</span>
                <b>{draft.parts.length}/8</b>
              </div>
              {MOUNT_SLOTS.map((mount) => {
                const part = draft.parts.find((item) => item.slot === mount);
                const art = part ? thumbs?.parts[part.kind] : null;
                return (
                  <div
                    key={mount}
                    className={`hangar-slot ${slot === mount ? 'is-selected' : ''} ${part ? 'is-filled' : ''}`}
                  >
                    <button className="hangar-slot-pick" onClick={() => setSlot(mount)}>
                      <span className="hangar-slot-art">
                        {art ? (
                          <img src={art} alt="" draggable={false} />
                        ) : (
                          <i className="hangar-slot-dot" />
                        )}
                      </span>
                      <span className="hangar-slot-copy">
                        <span>{SLOT_LABELS[mount]}</span>
                        <b>{part ? partSpec(part.kind).label : 'Empty'}</b>
                      </span>
                    </button>
                    {part && (
                      <button
                        className="hangar-slot-remove"
                        aria-label={`Remove ${partSpec(part.kind).label}`}
                        onClick={() => unmount(mount)}
                      >
                        ×
                      </button>
                    )}
                  </div>
                );
              })}
            </div>

            <div className="hangar-parts">
              <div className="hangar-slots-head">
                <span>2 · Mount on the {SLOT_LABELS[slot].toLowerCase()}</span>
                <b>{Object.keys(PART_CATALOG).length} modules</b>
              </div>
              <div className="hangar-part-grid">
                {(Object.keys(PART_CATALOG) as PartKind[]).map((kind) => {
                  const spec = PART_CATALOG[kind];
                  const violation = canAddPart(draft, kind, slot);
                  const art = thumbs?.parts[kind];
                  return (
                    <button
                      key={kind}
                      className={`hangar-part ${violation ? 'is-locked' : ''}`}
                      disabled={!!violation}
                      title={violation?.message ?? spec.blurb}
                      onClick={() => mount(kind)}
                    >
                      <span className="hangar-part-art">
                        {art ? (
                          <img src={art} alt="" draggable={false} />
                        ) : (
                          <i style={{ background: `#${spec.accent.toString(16).padStart(6, '0')}` }} />
                        )}
                      </span>
                      <span className="hangar-part-body">
                        <b>{spec.label}</b>
                        <em>{violation?.message ?? spec.blurb}</em>
                      </span>
                      <s>+{spec.mass.toFixed(1)}</s>
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="hangar-preview">
              <span className="hangar-preview-tag">Live preview</span>
              <CustomShipPreview blueprint={draft} />
              {def && (
                <div className="hangar-stats">
                  <span>
                    <em>Shields</em>
                    <b>{def.maxShields}</b>
                  </span>
                  <span>
                    <em>Damage</em>
                    <b>{def.laserDamage}</b>
                  </span>
                  <span>
                    <em>Speed</em>
                    <b>{Math.round(def.speed * 100)}%</b>
                  </span>
                  <span>
                    <em>Rate</em>
                    <b>{Math.round(def.fireInterval * 1000)} ms</b>
                  </span>
                  <span>
                    <em>Cooling</em>
                    <b>{def.cooling.toFixed(2)}</b>
                  </span>
                </div>
              )}
            </div>

            {error && <p className="hangar-error" role="alert">{error}</p>}

            <div className="modal-actions hangar-actions">
              <button className="btn-outline" onClick={() => setDraft(null)}>
                Back
              </button>
              <button className="btn-launch" onClick={() => setNamePrompt({ value: draft.name, shipId: null })} disabled={saving || busy}>
                <b>{saving ? 'Saving…' : 'Save to hangar'}</b>
              </button>
            </div>
          </div>
        )}

        {namePrompt !== null && (
          <div className="hangar-name-shade" role="presentation">
            <div className="hangar-name-card" role="dialog" aria-modal="true" aria-label="Name this hull">
              <span className="hangar-kicker">Save hull</span>
              <h3>{namePrompt.shipId ? 'Rename this hull' : 'Name your new hull'}</h3>
              <p>Everything on the lift — frame, modules and paint — is saved with this name.</p>
              <input
                autoFocus
                value={namePrompt.value}
                maxLength={HANGAR_NAME_MAX}
                placeholder="e.g. Crimson Lance"
                aria-label="Ship name"
                onChange={(event) => setNamePrompt({ ...namePrompt, value: event.target.value })}
                onKeyDown={(event) => {
                  if (event.key === 'Enter') void commitName();
                  if (event.key === 'Escape') setNamePrompt(null);
                }}
              />
              <div className="hangar-name-actions">
                <button className="btn-outline" onClick={() => setNamePrompt(null)} disabled={saving}>
                  Cancel
                </button>
                <button
                  className="btn-launch"
                  onClick={() => void commitName()}
                  disabled={saving || busy || namePrompt.value.trim().length < HANGAR_NAME_MIN}
                >
                  <b>{saving ? 'Saving…' : 'Save hull'}</b>
                </button>
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
