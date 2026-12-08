/**
 * Deterministic free-flight model shared by every peer.
 *
 * The numbers mirror the boss-arena controls in `game.ts` (mouse aim, banking,
 * smoothed throttle) so multiplayer flying feels exactly like the single-player
 * boss fight: full 3D freedom, no rails. Because host and guest run the same
 * function, the guest's prediction only drifts by floating-point noise, and the
 * host's snapshot can reconcile it with a tiny, invisible correction.
 */

export interface Vec3 {
  x: number;
  y: number;
  z: number;
}

export interface FlightPose {
  pos: Vec3;
  yaw: number;
  pitch: number;
  bank: number;
  speed: number;
}

export interface FlightInput {
  /** Steer axes already dead-zoned and eased by the sender ([-1, 1]). */
  ax: number;
  ay: number;
  /** -1 brake, 0 cruise, +1 full throttle. */
  throttle: number;
  /** -1 roll left, +1 roll right. */
  roll: number;
  boost: boolean;
}

export interface FlightParams {
  /** Ship top speed in world units per second. */
  maxSpeed: number;
  /** Top-speed multiplier while boost is held (defaults to 1.45). */
  boostFactor?: number;
  turnRate: number;
  pitchRate: number;
  /** Rad/s de alabeo al pulsar A/D (o el joystick táctil). */
  rollRate: number;
  /** Cuánto inclina las alas el viraje lateral (rad/s por unidad de ax). */
  bankFromSteer: number;
  /** Rad/s con los que el casco se endereza solo mientras va derecho. */
  levelRate: number;
}

/**
 * Physical limits of an online arena. These match the visible geometry exactly:
 * the wall the ship touches is the wall the map draws, so there is no invisible
 * boundary sitting in open sky.
 */
export interface ArenaBounds {
  shape: 'cylinder' | 'sphere';
  radius: number;
  floor: number;
  ceiling: number;
}

/** Half-width of a hull, kept clear of every surface. */
export const SHIP_RADIUS = 3.4;

export const DEFAULT_BOUNDS: ArenaBounds = {
  shape: 'sphere',
  radius: 320,
  floor: -320,
  ceiling: 320,
};

export const DEFAULT_FLIGHT: FlightParams = {
  maxSpeed: 58,
  boostFactor: 1.45,
  turnRate: 1.7,
  pitchRate: 1.32,
  rollRate: 2.5,
  bankFromSteer: 0.9,
  levelRate: 1.8,
};

export function flightParamsFor(shipSpeed: number, boostFactor = 1.45): FlightParams {
  return { ...DEFAULT_FLIGHT, maxSpeed: 58 * shipSpeed, boostFactor };
}

export function emptyPose(): FlightPose {
  return { pos: { x: 0, y: 0, z: 0 }, yaw: 0, pitch: 0, bank: 0, speed: 0 };
}

export function clonePose(pose: FlightPose): FlightPose {
  return {
    pos: { x: pose.pos.x, y: pose.pos.y, z: pose.pos.z },
    yaw: pose.yaw,
    pitch: pose.pitch,
    bank: pose.bank,
    speed: pose.speed,
  };
}

export function forwardVector(yaw: number, pitch: number): Vec3 {
  const cp = Math.cos(pitch);
  return { x: -Math.sin(yaw) * cp, y: Math.sin(pitch) * cp, z: -Math.cos(yaw) * cp };
}

/**
 * One fixed physics step. Mutates `pose`; call with a fixed dt for determinism.
 * Returns the speed (units/s) at which the hull hit a surface this step, or 0
 * when it flew free. Collisions are resolved by stopping the hull exactly on
 * the surface, so the arena wall doubles as the boundary.
 */
/** Rotación en cuaternión con el mismo orden que `THREE.Quaternion` (x, y, z, w). */
export interface Quat {
  x: number;
  y: number;
  z: number;
  w: number;
}

/** q = Ry(yaw) · Rx(pitch) · Rz(roll), el mismo orden YXZ que usa el render. */
export function quatFromEulerYXZ(pitch: number, yaw: number, roll: number): Quat {
  const cp = Math.cos(pitch * 0.5);
  const sp = Math.sin(pitch * 0.5);
  const cy = Math.cos(yaw * 0.5);
  const sy = Math.sin(yaw * 0.5);
  const cr = Math.cos(roll * 0.5);
  const sr = Math.sin(roll * 0.5);
  return {
    x: sp * cy * cr + cp * sy * sr,
    y: cp * sy * cr - sp * cy * sr,
    z: cp * cy * sr - sp * sy * cr,
    w: cp * cy * cr + sp * sy * sr,
  };
}

export function quatMultiply(a: Quat, b: Quat): Quat {
  return {
    x: a.w * b.x + a.x * b.w + a.y * b.z - a.z * b.y,
    y: a.w * b.y - a.x * b.z + a.y * b.w + a.z * b.x,
    z: a.w * b.z + a.x * b.y - a.y * b.x + a.z * b.w,
    w: a.w * b.w - a.x * b.x - a.y * b.y - a.z * b.z,
  };
}

/** Gira un vector del marco local del casco al del mundo. */
export function quatRotate(q: Quat, x: number, y: number, z: number): Vec3 {
  const tx = 2 * (q.y * z - q.z * y);
  const ty = 2 * (q.z * x - q.x * z);
  const tz = 2 * (q.x * y - q.y * x);
  return {
    x: x + q.w * tx + (q.y * tz - q.z * ty),
    y: y + q.w * ty + (q.z * tx - q.x * tz),
    z: z + q.w * tz + (q.x * ty - q.y * tx),
  };
}

/**
 * Separa una orientación en morro/rumbo/alabeo (YXZ). La misma orientación se
 * escribe de dos formas —(x, y, z) y (π − x, y + π, z + π)—, así que se elige
 * la más cercana al frame anterior: al cruzar la vertical los ángulos siguen
 * siendo continuos y el morro pasa de 90° sin saltar.
 */
export function quatToEulerYXZ(
  q: Quat,
  prevPitch = 0,
  prevYaw = 0,
  prevRoll = 0,
): { pitch: number; yaw: number; roll: number } {
  const m11 = 1 - 2 * (q.y * q.y + q.z * q.z);
  const m13 = 2 * (q.x * q.z + q.w * q.y);
  const m21 = 2 * (q.x * q.y + q.w * q.z);
  const m22 = 1 - 2 * (q.x * q.x + q.z * q.z);
  const m23 = 2 * (q.y * q.z - q.w * q.x);
  const m31 = 2 * (q.x * q.z - q.w * q.y);
  const m33 = 1 - 2 * (q.x * q.x + q.y * q.y);
  const pitch = Math.asin(Math.max(-1, Math.min(1, -m23)));
  // Gimbal exacto (morro clavado en la vertical): el rumbo sale del otro par.
  const yaw = Math.abs(m23) > 0.9999999 ? Math.atan2(-m31, m11) : Math.atan2(m13, m33);
  const roll = Math.abs(m23) > 0.9999999 ? 0 : Math.atan2(m21, m22);

  const basePitch = wrapAngle(pitch);
  const baseYaw = wrapAngle(yaw);
  const baseRoll = wrapAngle(roll);
  const altPitch = wrapAngle(Math.PI - pitch);
  const altYaw = wrapAngle(yaw + Math.PI);
  const altRoll = wrapAngle(roll + Math.PI);
  const cost =
    Math.abs(basePitch - prevPitch) + Math.abs(wrapAngle(baseYaw - prevYaw)) + Math.abs(wrapAngle(baseRoll - prevRoll));
  const altCost =
    Math.abs(altPitch - prevPitch) + Math.abs(wrapAngle(altYaw - prevYaw)) + Math.abs(wrapAngle(altRoll - prevRoll));
  if (altCost + 1e-6 < cost) return { pitch: altPitch, yaw: altYaw, roll: altRoll };
  return { pitch: basePitch, yaw: baseYaw, roll: baseRoll };
}

export function stepFlight(
  pose: FlightPose,
  input: FlightInput,
  dt: number,
  params: FlightParams,
  bounds: ArenaBounds = DEFAULT_BOUNDS,
  obstacles: readonly FlightObstacle[] = [],
): number {
  // Vuelo 6DOF sobre el marco del casco: el morro gira sobre el ala derecha, el
  // rumbo sobre el "arriba" del casco y el alabeo sobre el morro. Así el avión
  // cruza la vertical sin bloquearse y aguanta boca abajo, y como todos los ejes
  // siguen al casco los controles coinciden siempre con lo que se ve.
  const hull = quatFromEulerYXZ(pose.pitch, pose.yaw, pose.bank);
  const up = quatRotate(hull, 0, 1, 0);
  const right = quatRotate(hull, 1, 0, 0);

  const pitchRate = -input.ay * params.pitchRate;
  const yawRate = -input.ax * params.turnRate;
  // Viraje coordinado: las alas se inclinan al girar.
  let rollRate = -input.roll * params.rollRate - input.ax * params.bankFromSteer;
  // Nivelado automático solo con el casco derecho y sin alabeo pedido: boca
  // abajo no se endereza (así se puede volar invertido) y en la vertical no
  // pelea con el piloto.
  if (up.y > 0.05 && Math.abs(input.roll) < 0.1) rollRate -= right.y * params.levelRate;

  const spun = quatMultiply(hull, quatFromEulerYXZ(pitchRate * dt, yawRate * dt, rollRate * dt));
  const euler = quatToEulerYXZ(spun, pose.pitch, pose.yaw, pose.bank);
  pose.pitch = euler.pitch;
  pose.yaw = euler.yaw;
  pose.bank = euler.roll;

  const maxSpeed = params.maxSpeed * (input.boost ? (params.boostFactor ?? 1.45) : 1);
  const targetSpeed = input.throttle > 0 ? maxSpeed : input.throttle < 0 ? -maxSpeed * 0.3 : maxSpeed * 0.5;
  pose.speed += (targetSpeed - pose.speed) * Math.min(1, dt * (targetSpeed > pose.speed ? 2 : 3));

  const forward = forwardVector(pose.yaw, pose.pitch);
  pose.pos.x += forward.x * pose.speed * dt;
  pose.pos.y += forward.y * pose.speed * dt;
  pose.pos.z += forward.z * pose.speed * dt;

  const wallImpact = resolveBounds(pose, forward, bounds);
  return Math.max(wallImpact, resolveObstacles(pose, forward, obstacles));
}

/**
 * Solid scenery a hull can ram: rocks, ice shards and obelisks. Keeping this in
 * the shared flight model means the guest predicts a crash the host will bill.
 */
export interface FlightObstacle {
  x: number;
  y: number;
  z: number;
  /** Sphere radius, or the horizontal radius of a pillar. */
  radius: number;
  shape: 'sphere' | 'pillar';
  /** Pillar extent (ignored by spheres). */
  yMin?: number;
  yMax?: number;
}

/**
 * Pushes the hull out of the scenery it flew into and reports the impact speed.
 * The first contact is billed once, like a wall crash, so grinding along a rock
 * does not drain shields every frame.
 */
export function resolveObstacles(
  pose: FlightPose,
  forward: Vec3,
  obstacles: readonly FlightObstacle[],
): number {
  let impact = 0;
  const speed = Math.abs(pose.speed);
  for (const obstacle of obstacles) {
    if (obstacle.shape === 'sphere') {
      const dx = pose.pos.x - obstacle.x;
      const dy = pose.pos.y - obstacle.y;
      const dz = pose.pos.z - obstacle.z;
      const limit = obstacle.radius + SHIP_RADIUS;
      const dist = Math.hypot(dx, dy, dz);
      if (dist >= limit || dist < 0.0001) continue;
      const nx = dx / dist;
      const ny = dy / dist;
      const nz = dz / dist;
      // The normal points away from the rock, so a hull flying into it has a
      // negative dot product; the inward part is what the shields pay for.
      const inward = -(forward.x * nx + forward.y * ny + forward.z * nz);
      if (inward > 0.05) impact = Math.max(impact, speed * inward);
      pose.pos.x = obstacle.x + nx * limit;
      pose.pos.y = obstacle.y + ny * limit;
      pose.pos.z = obstacle.z + nz * limit;
      continue;
    }
    const yMin = (obstacle.yMin ?? -Infinity) - SHIP_RADIUS;
    const yMax = (obstacle.yMax ?? Infinity) + SHIP_RADIUS;
    if (pose.pos.y < yMin || pose.pos.y > yMax) continue;
    const dx = pose.pos.x - obstacle.x;
    const dz = pose.pos.z - obstacle.z;
    const limit = obstacle.radius + SHIP_RADIUS;
    const dist = Math.hypot(dx, dz);
    if (dist >= limit || dist < 0.0001) continue;
    const nx = dx / dist;
    const nz = dz / dist;
    const inward = -(forward.x * nx + forward.z * nz);
    if (inward > 0.05) impact = Math.max(impact, speed * inward);
    pose.pos.x = obstacle.x + nx * limit;
    pose.pos.z = obstacle.z + nz * limit;
  }
  return impact;
}

/**
 * Stops the hull on the arena surfaces and reports the outward impact speed.
 * The wall is a vertical cylinder (one radius, like the stone ring around the
 * sand) with a floor and a ceiling, so the map geometry and the physics agree.
 */
export function resolveBounds(pose: FlightPose, forward: Vec3, bounds: ArenaBounds): number {
  let impact = 0;
  const speed = Math.abs(pose.speed);
  if (bounds.shape === 'sphere') {
    const limit = bounds.radius - SHIP_RADIUS;
    const dist = Math.hypot(pose.pos.x, pose.pos.y, pose.pos.z);
    if (dist > limit && dist > 0.0001) {
      const nx = pose.pos.x / dist;
      const ny = pose.pos.y / dist;
      const nz = pose.pos.z / dist;
      const outward = forward.x * nx + forward.y * ny + forward.z * nz;
      if (outward > 0.05) impact = Math.max(impact, speed * outward);
      pose.pos.x = nx * limit;
      pose.pos.y = ny * limit;
      pose.pos.z = nz * limit;
    }
    return impact;
  }
  const wall = bounds.radius - SHIP_RADIUS;
  const flat = Math.hypot(pose.pos.x, pose.pos.z);
  if (flat > wall) {
    const nx = pose.pos.x / flat;
    const nz = pose.pos.z / flat;
    // Only the outward half of the velocity is a crash; sliding along the wall
    // (or flying parallel to it) is free.
    const outward = forward.x * nx + forward.z * nz;
    if (outward > 0.05) impact = Math.max(impact, speed * outward);
    pose.pos.x = nx * wall;
    pose.pos.z = nz * wall;
  }

  const floor = bounds.floor + SHIP_RADIUS;
  if (pose.pos.y < floor) {
    if (-forward.y > 0.05) impact = Math.max(impact, speed * -forward.y);
    pose.pos.y = floor;
  }
  const ceiling = bounds.ceiling - SHIP_RADIUS;
  if (pose.pos.y > ceiling) {
    if (forward.y > 0.05) impact = Math.max(impact, speed * forward.y);
    pose.pos.y = ceiling;
  }
  return impact;
}

/** Shortest way around the circle, used to interpolate yaw without spins. */
export function lerpAngle(from: number, to: number, t: number): number {
  let delta = ((to - from + Math.PI) % (Math.PI * 2)) - Math.PI;
  if (delta < -Math.PI) delta += Math.PI * 2;
  return from + delta * t;
}

export function lerp(from: number, to: number, t: number): number {
  return from + (to - from) * t;
}

export function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

/** Normaliza un ángulo a (-PI, PI] para permitir giros completos continuos. */
export function wrapAngle(angle: number): number {
  const turn = Math.PI * 2;
  return angle - turn * Math.floor((angle + Math.PI) / turn);
}

/**
 * Ray/sphere test used by the host to validate a shot. `radius` is the hit
 * volume, not the ship's visual size.
 */
export function rayHitsSphere(
  origin: Vec3,
  dir: Vec3,
  center: Vec3,
  radius: number,
  maxRange: number,
): { distance: number; point: Vec3 } | null {
  const dx = center.x - origin.x;
  const dy = center.y - origin.y;
  const dz = center.z - origin.z;
  const depth = dx * dir.x + dy * dir.y + dz * dir.z;
  if (depth < 2 || depth > maxRange) return null;
  const px = dx - dir.x * depth;
  const py = dy - dir.y * depth;
  const pz = dz - dir.z * depth;
  if (px * px + py * py + pz * pz > radius * radius) return null;
  return {
    distance: depth,
    point: { x: origin.x + dir.x * depth, y: origin.y + dir.y * depth, z: origin.z + dir.z * depth },
  };
}
