import { useEffect, useMemo, useRef, useState } from 'react';
import type { GameSnapshot } from './game/meta';

interface TutorialGuideProps {
  snap: GameSnapshot;
  coarse: boolean;
  /** Congela o libera la simulación mientras dura una lección. */
  onHold: (hold: boolean) => void;
}

type TutorialInput = keyof GameSnapshot['tutorial'];

interface TutorialStep {
  id: string;
  title: string;
  body: string;
  keys: string[];
  /** El mundo se detiene hasta que el jugador ejecuta este control. */
  hold: boolean;
  /** Contador de entrada que cierra la lección (solo pasos con espera). */
  input?: TutorialInput;
  /** Píxeles acumulados o pulsaciones necesarias. */
  threshold?: number;
  /** Meta jugada: se cumple volando, sin congelar la partida. */
  check?: (snap: GameSnapshot) => boolean;
}

function stepDone(step: TutorialStep, snap: GameSnapshot): boolean {
  if (step.check && step.check(snap)) return true;
  if (!step.input) return false;
  return snap.tutorial[step.input] >= (step.threshold ?? 1);
}

/** Lecciones de teclado y ratón: cada control se demuestra con el mundo parado. */
function keyboardSteps(): TutorialStep[] {
  return [
    {
      id: 'aim',
      title: '1 · Aim the nose',
      body: 'Move the mouse and the fighter turns to follow the reticle. The amber ring is the edge of your aim cone: you cannot shoot outside it, so swing the whole ship instead of fighting the cursor.',
      keys: ['Mouse'],
      hold: true,
      input: 'aim',
      threshold: 140,
    },
    {
      id: 'steer',
      title: '2 · Steer and throttle',
      body: 'W opens the throttle and S brakes. A and D roll the hull left and right, and the arrow keys do the same job. To climb straight up, aim the reticle at the sky and hold W: the ship keeps its speed and pulls vertical without stalling.',
      keys: ['W', 'S', 'A', 'D'],
      hold: true,
      input: 'steer',
    },
    {
      id: 'fire',
      title: '3 · Fire the cannon',
      body: 'Hold the left mouse button to fire. The heat bar beside the reticle fills as you shoot: release before it turns red or the cannon locks out until it cools.',
      keys: ['LMB'],
      hold: true,
      input: 'fire',
    },
    {
      id: 'boost',
      title: '4 · Boost',
      body: 'Hold Shift to burn the boost tank. The meter drains while you push and refills on its own. Save a little for the boss: a burst of boost is the fastest way to break a laser lock.',
      keys: ['Shift'],
      hold: true,
      input: 'boost',
    },
    {
      id: 'roll',
      title: '5 · Roll and fly inverted',
      body: 'Press Space to snap-roll, but you can also fly upside down for as long as you like: A/D roll the hull and the camera rolls with it, so the controls stay natural when you are inverted. Roll again, or level out gently, to come back upright. The roll burst gives you half a second of invulnerability.',
      keys: ['Space', 'A / D'],
      hold: true,
      input: 'roll',
    },
    {
      id: 'missile',
      title: '6 · Missiles',
      body: 'Press R or right click to launch a homing missile at the locked target. It deals splash damage and you carry four per rack, so use them on clusters of drones or on the boss when its core opens.',
      keys: ['R', 'RMB'],
      hold: true,
      input: 'missile',
    },
    {
      id: 'camera',
      title: '7 · Cameras',
      body: 'Press C to swap between the chase camera and the cockpit. The cockpit aims its gunsight from the nose and is the cleanest view for lining up a vertical climb or a boss weak point.',
      keys: ['C'],
      hold: true,
      input: 'camera',
    },
    {
      id: 'ring',
      title: '8 · Energy rings',
      body: 'Controls confirmed. Fly through the first energy ring to keep the combo alive: every ring adds speed and score, and a broken combo costs you the multiplier.',
      keys: ['Mouse', 'W'],
      hold: false,
      check: (snap) => snap.rings >= 1,
    },
    {
      id: 'drone',
      title: '9 · Drones',
      body: 'Shoot down one drone. Short taps keep the cannon cool, and each kill raises the combo and the score multiplier. Strafe with roll so you are never flying straight at a drone.',
      keys: ['LMB', 'A / D'],
      hold: false,
      check: (snap) => snap.kills >= 1,
    },
    {
      id: 'boss',
      title: '10 · Boss: the core',
      body: 'The Training Core is online. Bosses fight in three phases: phase 1 fires aimed volleys, phase 2 adds a rotating laser, phase 3 adds drones and faster bursts. Shoot the red bar at the top of the screen once to continue.',
      keys: ['LMB'],
      hold: false,
      check: (snap) => snap.bossActive && (snap.bossExposed > 0 || snap.bossPhase >= 2 || snap.bossHp < snap.bossMax),
    },
    {
      id: 'exposed',
      title: '11 · Phase 2: the laser',
      body: 'While the core glows it takes x1.7 damage: pour fire and missiles into it. In phase 2 a rotating laser sweeps the arena — roll through the gap instead of trying to outrun the beam.',
      keys: ['LMB', 'R', 'Space'],
      hold: false,
      check: (snap) => snap.bossActive && (snap.bossPhase >= 2 || snap.bossHp <= snap.bossMax * 0.35),
    },
    {
      id: 'phase3',
      title: '12 · Phase 3: stay moving',
      body: 'Phase 3 sends drones and tight bursts at the same time. Keep the throttle open, roll to throw off its aim and break contact when your shields drop: they regenerate fastest when you are not being hit.',
      keys: ['W', 'A / D', 'Space'],
      hold: false,
      check: (snap) => snap.bossActive && (snap.bossPhase >= 3 || snap.bossHp <= snap.bossMax * 0.18),
    },
    {
      id: 'finish',
      title: '13 · Finish it',
      body: 'Drain the boss health bar to clear the tutorial. The extraction gate opens on the far side of the arena: fly through it and the next sector unlocks.',
      keys: ['LMB', 'R'],
      hold: false,
      check: (snap) => snap.bossHp <= 0 || snap.status === 'won',
    },
  ];
}

/** Lecciones táctiles: joystick, arrastre y botones de acción. */
function touchSteps(): TutorialStep[] {
  return [
    {
      id: 'steer',
      title: '1 · The joystick',
      body: 'Push the joystick on the left to fly: sideways rolls the hull, up and down opens or cuts the throttle. It springs back to the centre when you let go. Push it once to continue.',
      keys: ['Joystick'],
      hold: true,
      input: 'steer',
    },
    {
      id: 'aim',
      title: '2 · Aim with your thumb',
      body: 'Drag anywhere on the right side of the screen to swing the reticle, or slide your thumb on FIRE: both move the cursor exactly with your finger. The amber ring is the edge of your aim cone. Slide once to continue.',
      keys: ['Drag', 'Thumb'],
      hold: true,
      input: 'aim',
      threshold: 90,
    },
    {
      id: 'fire',
      title: '3 · Fire',
      body: 'Hold FIRE to shoot bursts. Long bursts overheat the cannon: tap it to keep it cool. You can keep aiming while you fire by sliding your thumb on the same button.',
      keys: ['Fire'],
      hold: true,
      input: 'fire',
    },
    {
      id: 'boost',
      title: '4 · Boost',
      body: 'Hold BOOST (top corner of the action pad) to accelerate hard. The meter refills on its own once you release it.',
      keys: ['Boost'],
      hold: true,
      input: 'boost',
    },
    {
      id: 'roll',
      title: '5 · Roll and fly inverted',
      body: 'Tap ROLL for a fast spin with half a second of invulnerability. To hold an inverted line, push the joystick sideways and keep the throttle open: the camera rolls with the hull and the controls stay natural, so you can climb vertically or hang upside down without fighting the plane.',
      keys: ['Roll', 'Joystick'],
      hold: true,
      input: 'roll',
    },
    {
      id: 'missile',
      title: '6 · Missiles',
      body: 'Tap MISSILE. It locks the nearest target and deals splash damage, ideal against drone clusters or the boss core when it opens.',
      keys: ['Missile'],
      hold: true,
      input: 'missile',
    },
    {
      id: 'ring',
      title: '7 · Energy rings',
      body: 'Controls confirmed. Fly through the first energy ring to keep the combo alive: every ring adds speed and score.',
      keys: ['Joystick'],
      hold: false,
      check: (snap) => snap.rings >= 1,
    },
    {
      id: 'drone',
      title: '8 · Drones',
      body: 'Shoot down one drone with short taps. Every kill raises the combo and the score multiplier, and rolling keeps their shots off you.',
      keys: ['Fire'],
      hold: false,
      check: (snap) => snap.kills >= 1,
    },
    {
      id: 'boss',
      title: '9 · Boss: the core',
      body: 'The Training Core is online. Bosses fight in three phases: phase 1 fires aimed volleys, phase 2 adds a rotating laser, phase 3 adds drones and faster bursts. Shoot the red bar at the top of the screen once to continue.',
      keys: ['Fire'],
      hold: false,
      check: (snap) => snap.bossActive && (snap.bossExposed > 0 || snap.bossPhase >= 2 || snap.bossHp < snap.bossMax),
    },
    {
      id: 'exposed',
      title: '10 · Phase 2: the laser',
      body: 'While the core glows it takes x1.7 damage: pour fire and missiles into it. In phase 2 a rotating laser sweeps the arena — roll through the gap, or climb over the beam with the joystick.',
      keys: ['Fire', 'Missile', 'Roll'],
      hold: false,
      check: (snap) => snap.bossActive && (snap.bossPhase >= 2 || snap.bossHp <= snap.bossMax * 0.35),
    },
    {
      id: 'phase3',
      title: '11 · Phase 3: stay moving',
      body: 'Phase 3 sends drones and tight bursts at the same time. Keep the throttle open, roll to throw off its aim and break contact when your shields drop: they regenerate fastest when you are not being hit.',
      keys: ['Joystick', 'Roll'],
      hold: false,
      check: (snap) => snap.bossActive && (snap.bossPhase >= 3 || snap.bossHp <= snap.bossMax * 0.18),
    },
    {
      id: 'finish',
      title: '12 · Finish it',
      body: 'Drain the boss health bar to clear the tutorial. The extraction gate opens on the far side of the arena: fly through it and the next sector unlocks.',
      keys: ['Fire', 'Missile'],
      hold: false,
      check: (snap) => snap.bossHp <= 0 || snap.status === 'won',
    },
  ];
}

export function TutorialGuide({ snap, coarse, onHold }: TutorialGuideProps) {
  const steps = useMemo(() => (coarse ? touchSteps() : keyboardSteps()), [coarse]);
  const [step, setStep] = useState(0);
  const [dismissed, setDismissed] = useState(false);
  const prevStatus = useRef(snap.status);

  // Una partida nueva (incluido un reintento) empieza por la primera lección.
  useEffect(() => {
    const previous = prevStatus.current;
    if (snap.status === 'playing' && previous !== 'playing' && previous !== 'paused') {
      setStep(0);
      setDismissed(false);
    }
    prevStatus.current = snap.status;
  }, [snap.status]);

  const current = steps[Math.min(step, steps.length - 1)];

  // Camina por todas las lecciones ya cumplidas: quien encadena acciones no se
  // queda mirando una instrucción vieja.
  useEffect(() => {
    if (snap.status !== 'playing' || dismissed) return;
    let next = step;
    while (next < steps.length - 1 && stepDone(steps[next], snap)) next += 1;
    if (next !== step) setStep(next);
  }, [snap, step, steps, dismissed]);

  const ready = snap.status === 'playing' && !dismissed;
  const flying = snap.phase === 'flight' || snap.phase === 'finale';
  // La espera solo existe sobre una lección de control, ya en vuelo y sin la
  // cinemática de entrada en marcha (que necesita su propio tiempo).
  const hold =
    ready && !snap.intro && flying && Boolean(current?.hold) && !stepDone(current, snap);

  useEffect(() => {
    onHold(hold);
  }, [hold, onHold]);

  // Al salir de la lección (nivel terminado, componente desmontado) nunca se
  // deja el mundo congelado.
  useEffect(() => () => onHold(false), [onHold]);

  if (!ready) return null;

  const index = Math.min(step, steps.length - 1);

  return (
    <aside className={`tutorial-guide ${hold ? 'is-hold' : ''}`} role="status" aria-live="polite">
      <div className="tutorial-guide-head">
        <span className="tutorial-tag">
          Training · {index + 1}/{steps.length}
        </span>
        <button className="tutorial-skip" onClick={() => setDismissed(true)}>
          Skip
        </button>
      </div>
      {hold ? (
        <div className="tutorial-hold">
          <i aria-hidden />
          Simulation paused — perform the control
        </div>
      ) : (
        <div className="tutorial-hold is-objective">
          <i aria-hidden />
          Objective — keep flying
        </div>
      )}
      <h3>{current.title}</h3>
      <p>{current.body}</p>
      <div className="tutorial-keys">
        {current.keys.map((key) => (
          <kbd key={key}>{key}</kbd>
        ))}
      </div>
      <div className="tutorial-dots" aria-hidden>
        {steps.map((_, i) => (
          <i key={i} className={i < index ? 'is-done' : i === index ? 'is-on' : ''} />
        ))}
      </div>
    </aside>
  );
}
