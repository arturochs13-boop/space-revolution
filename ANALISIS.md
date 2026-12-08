# AeroBreaker: Sector-X — Auditoría de producto, UX y *game feel*

**Fecha:** 17 nov 2026 · **Versión analizada:** la que corre en `localhost:5173` con el código actual
**Alcance:** experiencia completa (menú, riel, combate, jefe, free flight, resultado, móvil, audio y arquitectura frontend).

---

## 1. Veredicto en 30 segundos

AeroBreaker **no está roto**: hay un juego real, con una base técnica mejor de lo que aparenta (Three.js + React, semilla diaria, 5 sectores, 3 naves, jefes de dos fases, audio sintetizado, build dividido). El problema es que **la experiencia se percibe como un prototipo**, no como un arcade terminado.

Las cinco causas principales son:

1. **No hay *juice*:** disparar, impactar y destruir no producen una respuesta física ni audiovisual suficiente.
2. **La composición esconde la acción:** nave muy grande, *tether* de ~500 px, fondo casi negro y objetivos pequeños.
3. **El disparo es incómodo por diseño:** cada clic lanza una ráfaga de 3 tiros y mantener el gatillo no hace nada.
4. **El ritmo es plano:** 45–55 segundos de riel automático con poco que hacer antes de un jefe que dura otro bloque.
5. **Faltan claridad, pausa, progresión y pulido de estados:** el menú se solapa, el HUD se ve detrás del menú, Esc abandona la partida, el móvil tiene un bug de puntería y no hay meta a largo plazo.

**La buena noticia:** el motor y la arquitectura no necesitan reescribirse. El salto drástico está en **diseño de juego, feedback, composición y flujo de usuario**, no en más tecnología.

> Si solo hubiera que elegir una cosa: **arreglar el disparo y el feedback de combate**. La segunda: **menú y HUD**. La tercera: **acortar y densificar la fase de riel**. Después, progresión.

---

## 2. Lo que ya está bien (y hay que conservar)

- **La base técnica:** React 19 + Vite 7 + Three.js 181, TypeScript estricto, build separado (`three`, `game`, UI). El menú pinta sin descargar el motor.
- **La semilla diaria:** cada sector es idéntico para todos los jugadores del día. Es un gancho excelente; está desaprovechado porque no hay leaderboard ni comparación visible.
- **Las tres naves:** la idea de perfiles (equilibrada / interceptor / pesada) está bien planteada en `ships.ts`.
- **El jefe de dos fases:** exposición del núcleo, drones de apoyo, láser rotatorio y anillo radial con hueco. Hay una base de *raid boss* que merece más claridad y puesta en escena.
- **El audio sintetizado:** láser, impactos, anillos, sobrecalentamiento, zumbido de motores. Es ligero y coherente; no necesita samples pesados.
- **La estética low-poly:** es una decisión válida y barata. El problema no es el estilo, es la iluminación, el contraste y la composición.
- **La intención táctil:** joystick, aim pad, FIRE, ROLL. El planteamiento es correcto; la implementación tiene fallos concretos.
- **El rendimiento consciente:** `InstancedMesh` en la ciudad, geometrías compartidas, `antialias: false`, música en streaming.

---

## 3. La experiencia actual, en capturas

### 3.1 Menú de escritorio

![Menú actual anotado](docs/analisis/menu-anotado.png)

- El título **AEROBREAKER** se sale de su columna y se solapa con el párrafo de introducción. Es el primer *bug* visual que ve el jugador.
- El **HUD de partida** (escudos, cañón, puntuación, combo) está visible detrás del menú. Parece que no se limpió el estado.
- El fondo 3D está prácticamente negro y tapado por la tarjeta: no hay *attract mode* ni nave protagonista.
- El menú pide leer y decidir demasiado antes de jugar: 5 sectores + 3 naves + párrafo largo. En móvil, **el botón de JUGAR queda fuera de la pantalla**.

### 3.2 Partida de riel

![Partida actual anotada](docs/analisis/juego-anotado.png)

- La nave ocupa un cuarto del ancho y el **tether** (el círculo punteado) ocupa 500 px de diámetro: más de la mitad del alto. El jugador mira el UI, no el mundo.
- El fondo es negro con estrellas estáticas. No hay líneas de velocidad, polvo cercano, estelas de motor ni referencias de profundidad.
- El asteroide que tapa la nave es casi del mismo color que el fondo. La lectura de peligro es baja.
- No hay **hit marker**, números de daño, barra de vida de enemigos, confirmación de muerte ni popups de puntuación. El disparo se siente como una linea que desaparece.
- El jugador no sabe cuánto falta para el jefe ni cuál es el objetivo inmediato.

### 3.3 Ciudad

![Ciudad actual anotada](docs/analisis/ciudad-anotada.png)

- Neón Prime es casi negro. Los edificios apenas se distinguen; las bandas de neón son escasas y pequeñas.
- No hay iluminación de contraste que separe corredor, fachadas y fondo. La ciudad se lee como una caja.
- El corredor central está vacío: no hay tráfico, carteles grandes, turbinas, ni puntos de interés.

### 3.4 Móvil

![Menú móvil anotado](docs/analisis/movil-menu-anotado.png)
![Partida móvil anotada](docs/analisis/movil-juego-anotado.png)

- En 390×844 el menú es un scroll largo; el CTA está muy abajo y no hay indicación de que haya que bajar.
- El HUD usa textos de 8–10 px; el combo y la puntuación están lejos del pulgar y del centro de atención.
- El chip de sector se coloca en la zona baja, cerca de los pulgares y de los botones.
- **El aim pad no gira la nave en free flight ni en el jefe** (ver hallazgo técnico 4.7). En esos modos solo funciona el joystick, así que apuntar con precisión es imposible.
- El botón FIRE exige tocar repetidamente para cada ráfaga; no hay disparo mantenido.

---

## 4. Diagnóstico por áreas

### 4.1 Primera impresión y menú

| # | Hallazgo | Por qué duele | Evidencia |
|---|---|---|---|
| 1 | El título se solapa con el texto de introducción | Primer contacto parece roto | `styles.css` `.title` en 370, `.menu-head` en 764; captura |
| 2 | HUD visible en menú y resultados | Ruido visual; parece un estado a medio hacer | `App.tsx` 170–248; el HUD no se oculta |
| 3 | CTA fuera de pantalla en móvil | Abandono antes de jugar | captura 390×844 |
| 4 | Muro de texto y 8 tarjetas antes de jugar | Parálisis por elección; el jugador quiere jugar ya | `App.tsx` 298–359 |
| 5 | No hay *attract mode* ni nave visible | El menú no vende el juego | `game.ts` `updateMenu` 1015–1022; `resetWorld` deja el mundo vacío |
| 6 | Iconos emoji (🔊/🔇/✕) | Inconsistencia entre sistemas y poca identidad | `App.tsx` 198–203 |
| 7 | No hay ajustes: sensibilidad, volumen, calidad, accesibilidad | El jugador no puede adaptar la experiencia | no existe UI |

### 4.2 Onboarding y claridad

| # | Hallazgo | Por qué duele | Evidencia |
|---|---|---|---|
| 8 | Nadie enseña el tether, el calor, el roll ni la diferencia riel/free | El jugador no entiende por qué la retícula se queda corta | texto del menú + `updateReticleDom` |
| 9 | El tutorial es un párrafo, no una práctica | Se olvida antes de empezar | `App.tsx` 298–302 |
| 10 | El botón ROLL no muestra recarga y `canRoll` no se usa | El jugador no sabe cuándo puede usarlo | `meta.ts` 22; `App.tsx` 25 y 271–281 |
| 11 | El jefe expone el núcleo durante 2,2 s, pero no se anuncia | La mecánica clave no se aprende | `game.ts` 1356–1369; HUD 223–235 |
| 12 | No hay objetivo, progreso de sector ni distancia al jefe | El riel se siente como esperar | `App.tsx` 215–247 |

### 4.3 Combate y *game feel*

| # | Hallazgo | Por qué duele | Evidencia |
|---|---|---|---|
| 13 | Mantener el gatillo no dispara; solo hay ráfagas de 3 por clic | Cansancio de clic y sensación de arma rota | `game.ts` 1415–1431 y 1900–1915; `laserHeld` se asigna pero nunca se lee |
| 14 | Sin hit marker, daño flotante ni confirmación de muerte | No sabes si estás acertando | `fireLaser` 1434–1448 |
| 15 | Sin vida visible en drones; sin *target bracket* | No puedes priorizar objetivos | `addDrone` 791–822 |
| 16 | Sin telegraphs claros ni audio direccional | Los proyectiles parecen injustos | `updateRailWorld` 1107–1112; `updateBossAttacks` 1347+ |
| 17 | El roll no tiene estela, sonido ni feedback de invulnerabilidad | No se siente habilidad | `updateRoll` 1658–1666 |
| 18 | El daño recibido no indica dirección | Frustración al no saber de dónde vino | `hurt` 1597–1609 |
| 19 | El combo solo sube con anillos/muertes y se pierde con cualquier golpe | No se puede construir ni lucir | `bumpCombo` 1675–1678; `hurt` 1606 |
| 20 | No hay *shield regen* (la variable existe sin uso) | Un error temprano condena toda la run | `game.ts` 94 y 335 |

### 4.4 Ritmo y navegación

| # | Hallazgo | Por qué duele | Evidencia |
|---|---|---|---|
| 21 | Riel de 3.000 u a 58 u/s ≈ 52 s (Neón ≈ 45 s, Hielo ≈ 55 s) | Demasiado tiempo sin decisiones interesantes | `levels.ts` 94/106/122; `game.ts` 316 |
| 22 | Contenido espaciado y muy oscuro | El corredor se siente vacío | `buildRail` 549–578 |
| 23 | No hay ramas, atajos, riesgos ni eventos | Una sola línea recta; poca rejugabilidad | `buildRail` |
| 24 | Free flight no tiene objetivo ni extracción | Es un arenero sin tensión | `levels.ts` 126–153; `buildFreeWorld` 580–590 |
| 25 | Los sectores cambian paleta, no geometría/reglas | Se sienten como el mismo nivel recoloreado | `levels.ts` 35–81; `buildPlanet` 710–734 |

### 4.5 Resultado, progresión y retención

| # | Hallazgo | Por qué duele | Evidencia |
|---|---|---|---|
| 26 | Resultado con 3 números y rango; sin precisión, anillos, bajas ni daño | Cierre débil; no hay historia que contar | `App.tsx` 389–427 |
| 27 | No hay indicador de nuevo récord ni medallas | El esfuerzo no se celebra | `finalizeBest` 1644–1654 |
| 28 | Solo se guarda el mejor score por sector | No hay objetivo a medio plazo | `meta.ts` 31–46 |
| 29 | No hay desbloqueos, misiones diarias, rachas ni logros | Nada tira de ti para volver mañana | no existe |
| 30 | El seed diario no tiene leaderboard ni comparación | El gancho se queda en una línea de texto | `README` 30–31 |
| 31 | El resultado invita a pegar en Reddit, pero no hay integración | Promesa incumplida; fricción | `README` 86–91; `App.tsx` 424 |
| 32 | El seed del menú es hex (`2E4FE61F`) y el del share es la fecha (`20261117`) | Inconsistencia de identidad | `App.tsx` 291; `meta.ts` 48–50 |

### 4.6 Móvil

| # | Hallazgo | Por qué duele | Evidencia |
|---|---|---|---|
| 33 | El aim pad no controla la nave en free/boss | Puntería táctil rota en dos modos | `App.tsx` 252 y 444–469; `game.ts` 432–436 y 1779–1786 (el `pointer` no se actualiza) |
| 34 | Disparo a toques, no mantenido | Fatiga y peor sensación que en escritorio | `App.tsx` 254–267 |
| 35 | Sin safe-area / landscape guidance | Notch y gestos del sistema interfieren | `index.html` viewport; CSS fija px |
| 36 | Textos de 8–10 px | Ilegibles en pantalla pequeña | `styles.css` 183, 246, 826–862, etc. |
| 37 | El chip de sector ocupa la zona de pulgares | Toques accidentales | captura móvil |

### 4.7 Accesibilidad

| # | Hallazgo | Por qué duele | Evidencia |
|---|---|---|---|
| 38 | `maximum-scale=1, user-scalable=no` | Impide zoom; mala práctica | `index.html` 7 |
| 39 | Sin pausa real ni opción de reducir movimiento | No se puede interrumpir sin perder | `App.tsx` 109–118 |
| 40 | Sin remapeo, aim assist, modo daltónico ni subtítulos de audio | Excluye a parte del público | no existe |
| 41 | Sin estilos de foco propios ni navegación por teclado en menús | Dependencia total del ratón; el foco por defecto no encaja con la UI | CSS no define `:focus-visible` |
| 42 | Sin opción de disparar con teclado | Solo ratón/táctil | `onPointerDown` |

### 4.8 Técnico y rendimiento

| # | Hallazgo | Por qué duele | Evidencia |
|---|---|---|---|
| 43 | El cursor nativo no se oculta; conviven cursor y retícula | Sensación de prototipo | `.stage canvas` no define `cursor: none` |
| 44 | El estado se emite a React 10 veces/s y re-renderiza toda la app, también en menú | Coste evitable en móvil; leer `localStorage` por tarjeta en cada render | `game.ts` 1006–1010 y 1819–1848; `App.tsx` 324 |
| 45 | Geometrías únicas de arena/jefe no se liberan al reiniciar | Fuga de memoria en sesiones largas | `buildArena` 861–895; `buildWarden/Core` 912–964; `resetWorld` 521–545 |
| 46 | `applyShake` resta por frame, no por segundo | El shake cambia con los Hz | `game.ts` 1728–1734 |
| 47 | `hitscan`/`aimDir`/`enemyTargets` asignan vectores y arrays por disparo/frame | Basura para el GC en móvil | `game.ts` 1450–1476 y 1684–1702 |
| 48 | El juego renderiza a 60 fps en el menú y no pausa simulación/audio al ocultar la pestaña | Batería y calor innecesarios; la run sigue viva al volver | `tick` 978–1013; solo se limpia input en `onBlur` |
| 49 | No hay detección de fallo de WebGL ni `catch` del import | Pantalla negra y botón “Cargando…” eterno | `App.tsx` 79–86 |
| 50 | Música de 4,3 MB por pista (~8,6 MB si se cambia de sector) | Datos y espera en móvil | `public/audio/*.mp3` |
| 51 | No hay `og:image`; el copy promete “misiles de fijación” que no existen | Compartir se ve pobre; expectativa incumplida | `index.html` 15–25 |
| 52 | Los `.gltf` de la raíz son placeholders de ~850 bytes y no se usan | Deuda/confusión de assets | `aerobreaker_*.gltf` |

---

## 5. Las 7 causas raíz

1. **Falta de *juice*.** El juego tiene reglas, pero no consecuencias visibles. Un arcade vive de la respuesta inmediata: flash, sonido, números, sacudida, partículas, hitstop, popups.
2. **Mala composición de cámara.** La nave y el tether ocupan el centro; el objetivo es pequeño y oscuro. El jugador no puede leer la acción.
3. **El disparo no es divertido.** Un clic = 3 tiros; mantener no hace nada. Eso convierte el acto central del juego en un trámite.
4. **Ritmo plano.** Riel largo y poco denso, sin picos ni eventos, seguido de un jefe con mecánicas no comunicadas.
5. **Falta de claridad.** Tether, calor, roll, exposición del núcleo, progreso y objetivo no se explican ni se muestran en el momento adecuado.
6. **No hay meta.** Sin medallas, desbloqueos, comparación diaria ni razones para repetir, la segunda run no tiene gancho.
7. **Pulido y estados incompletos.** Menú solapado, HUD en menú, cursor doble, Esc que abandona, errores sin UI, móvil roto en puntería.

---

## 6. Rediseño propuesto: “90 segundos que piden otra run”

### 6.1 La promesa

Un arcade de puntuación, no un simulador: **una nave, una cadena de combo, un jefe, una marca personal**. Cada partida debe durar 90–120 s, dejar una estadística que mejorar y una captura que compartir.

El *daily seed* debe ser el corazón: “hoy todo el mundo vuela el mismo sector; mañana cambia”. Para eso hace falta comparación visible y una razón para volver.

### 6.2 Loop propuesto

| Tiempo | Beat | Qué aprende / siente el jugador |
|---|---|---|
| 0–10 s | *Drop-in* con objetivo delante y prompt contextual | “Muevo, disparo, esquivo” |
| 10–35 s | Anillos + primera oleada de drones; sube el combo | “Estoy encadenando; puedo arriesgar” |
| 35–55 s | Evento del sector: lluvia de asteroides, dron kamikaze, puerta de neón, turba de cazas | “El sector tiene personalidad” |
| 55–65 s | Entrada al jefe con *slow-mo* + nombre + barra segmentada | “Esto es el clímax” |
| 65–110 s | Jefe de 2–3 fases; weak point señalado; drones de apoyo | “Aprendo el patrón y mejoro” |
| 110–120 s | Resultado: rango, medalla, stats, nuevo récord, compartir, reintentar | “La próxima lo hago mejor” |

Para el modo diario, el riel puede ser incluso más corto (25–35 s) porque la gracia es el jefe y el score. Para free flight, convertirlo en **zona de práctica / exploración** con contratos cortos, no en el menú principal.

### 6.3 Combate 2.0

- **Primario (mantener LMB / FIRE):** disparo automático con calor. El clic corto sigue funcionando como ráfaga, pero mantener dispara. El sobrecalentamiento debe tener una señal clara (barra roja, clic, “ENFRIANDO”).
- **Secundario (clic derecho / MISIL):** misiles de fijación con 2–3 cargas. Mantener el retículo sobre un enemigo 0,6 s lo fija; los misiles resuelven el problema de precisión a distancia y cumplen la promesa que ya aparece en el `og:description`. Recarga por bajas/anillos.
- **Barrel roll (Espacio/Shift):** invulnerabilidad breve, estela, sonido y **recarga visible**; usar `shipDef.rollCooldown` de verdad. *Perfect dodge*: si una bala pasa cerca durante el roll, suma combo y un pequeño *slow-mo*.
- **Overdrive (tecla R / botón):** se carga con combo; 4 s de disparo sin calor y multiplicador x2. Es la válvula de escape que convierte una buena racha en un pico de puntuación.
- **Combo:** matar, pasar anillos, rozar asteroides y esquivar balas por poco suben el multiplicador; un temporizador visible lo mantiene. El daño no resetea a x1 de golpe: baja un nivel (menos castigo, más tensión).
- **Enemigos con roles:** scout (actual), interceptor que cruza, torreta anclada a asteroide, kamikaze telegrafiado y dron con escudo que obliga a flanquear. Cada uno con silueta, color y sonido propios.
- **Jefe:** barra segmentada por fases, nombre del ataque en HUD (“ANILLO RADIAL”, “LÁSER”), telegraph de 1 s, núcleo expuesto con texto “NÚCLEO EXPUESTO ×1.7” y temporizador. Al morir, opción de reintentar el jefe si ya se llegó una vez (con penalización de score), para no repetir 50 s de riel.

### 6.4 Feedback obligatorio

Cada impacto debe encadenar, como mínimo:

1. *Muzzle flash* + tracer desde el ala correcta.
2. *Hit spark* en el punto de impacto.
3. *Hit marker* breve en el retículo.
4. Número de daño flotante (o barra de vida del enemigo).
5. Sonido con variación de tono.
6. En muerte: explosión, onda de choque, popup “+120”, sacudida leve y, si es grande, *hitstop* de 40–60 ms.

Y al recibir daño: arco direccional, viñeta roja, pulso de escudo y un aviso de “escudos críticos” con audio propio.

### 6.5 Menú

Reemplazar la tarjeta actual por una pantalla con jerarquía clara:

- **Hero del sector diario** con nombre, dificultad, récord, medalla y un CTA grande: **JUGAR** (o **DESPEGAR**).
- **Selector de nave** en una fila de 3 tarjetas compactas, con una nave recomendada para nuevos.
- **“Más modos”** para free flight, práctica y sectores anteriores, en un desplegable; no compite con el CTA.
- **Ajustes** (audio, sensibilidad, calidad, accesibilidad) en un panel lateral.
- **Récords/medallas** visibles sin scroll.
- En móvil: CTA fijo arriba o *sticky* abajo, una sola columna, textos de 13–16 px y sin scroll obligatorio.
- Fondo: nave en *showcase* con luz de borde, estelas y el sector detrás; no una tarjeta sobre negro.

El título debe ser una pieza de identidad, pero **nunca puede solaparse**: usar `min-width: 0`, `overflow-wrap`, un tamaño `clamp()` más conservador y una columna de texto separada.

### 6.6 HUD

- Arriba izquierda: **escudos** (número + barra), **calor** (barra/aro) y estado crítico.
- Arriba centro: **objetivo/progreso** del sector (“JEFE EN 18 s” o barra con icono).
- Arriba derecha: **score** grande, combo con temporizador circular y multiplicador.
- Abajo izquierda: **radar** mínimo (anillos, drones, jefe) y aviso de objetivos fuera de pantalla.
- Abajo derecha: **ROLL** y **OVERDRIVE** con recarga radial; en móvil, botones grandes y separados.
- Jefe: barra segmentada, fase y nombre del ataque; el núcleo expuesto se marca en el mundo con un rombo y texto.
- Menos cajas y más contraste; tipografía mínima de 12–14 px; iconos SVG, no emoji.
- Ocultar el HUD en menú/resultado y atenuarlo fuera de combate.

### 6.7 Móvil

- **Landscape recomendado** para la acción, con un overlay “gira el dispositivo” o un modo retrato rediseñado. Un arcade 3D con este campo de visión no cabe bien en 390 px de ancho.
- Safe areas (`env(safe-area-inset-*)`), márgenes para notch y barra de gestos.
- **Joystick izquierdo** para mover; **arrastre relativo en la mitad derecha** para apuntar; **FIRE mantenido** con auto-fire opcional; **MISSILE** y **ROLL** con recarga; sin chip en la zona de pulgares.
- Arreglar el aim pad: debe actualizar la misma variable que usa el vuelo (`pointer`), no solo el retículo visual. Añadir zona muerta, sensibilidad y opción de aim assist.
- Un botón “TAP TO PLAY” grande y accesible; no obligar a hacer scroll.

### 6.8 Presentación y audio

- **Dirección de arte:** mantener low-poly, subir contraste. Asteroides con borde iluminado; ciudad con ventanas emisivas y carteles grandes; hielo con cristales y niebla azul; nebulosas de fondo por sector.
- **Luz:** hemisférica + rim light en la nave; motores emisivos; un foco que siga al jugador para que la silueta nunca se pierda contra el fondo.
- **Movimiento:** líneas de velocidad, motas de polvo cercanas, estelas de motor, FOV que sube con la velocidad, balanceo de cámara y un pequeño *camera lag*.
- **Postproceso con presupuesto:** bloom selectivo y viñeta; en calidad baja, sustituir por sprites de glow. No meter *chromatic aberration* global.
- **Audio:** capas de motor, música con intensidad por combo/fase, *stingers* de jefe, *ducking* al recibir daño, sliders separados de música/SFX y botón de mute persistente. Recomprimir pistas a 96–128 kbps Opus/M4A (de ~4,3 MB a ~1,5–2 MB).
- **Copy:** un solo idioma. Los nombres propios pueden quedar en inglés, pero el resto debe ser coherente (hoy convive “Seed diaria” con “Cada clic…” y “The Overlord Core”). Corregir la promesa de “misiles de fijación” o implementarla.

### 6.9 Onboarding

- Un *first-run* de 3 tarjetas: “Vuela”, “Dispara”, “Rueda”. Se cierra con un botón, no con un párrafo.
- Durante los primeros 20 s, prompts contextuales de una línea: “Mantén para disparar”, “El círculo marca tu alcance”, “Espacio para esquivar”.
- Un modo práctica accesible desde el menú; no castigar la primera run.
- Detectar input real (primer toque/ratón) en vez de confiar solo en `(pointer: coarse)`.

### 6.10 Progresión y rejugabilidad

- **Medallas por sector:** Bronce (terminar), Plata (superar X score), Oro (todos los anillos / sin daño), As (tiempo + precisión). Se ven en el menú y en el resultado.
- **Desbloqueos:** naves o skins por medallas/rachas; no grind, sí objetivos.
- **Racha diaria:** “3 días seguidos” con recompensa cosmética.
- **Leaderboard local** de las 5 mejores runs por sector/nave, con fecha y nave; después global.
- **Reto diario compartible:** tarjeta de resultado generada en canvas (score, rango, medalla, seed) + Web Share API; enlace con reto.
- **Historial de run:** precisión, anillos, bajas, daño recibido, tiempo, fase alcanzada; permite aprender.
- **Logros:** primer jefe, 20x combo, sin daño, 10 anillos seguidos, etc. Con notificaciones discretas.
- **Semanal:** mutador (p. ej. “sin escudos”, “solo misiles”) para variedad; no hace falta contenido nuevo cada semana.

---

## 7. Deuda técnica priorizada

| Prioridad | Problema | Acción concreta |
|---|---|---|
| P0 | Click-only fire | Usar `laserHeld`/`touchFiring` en `handleFiring`, mantener cola de ráfaga y permitir disparo continuo; ajustar calor. |
| P0 | Sin pausa | Añadir estado `paused` a `GameStatus`; Esc alterna pausa; detener timers/audio; overlay con Reanudar/Ajustes/Abandonar. |
| P0 | Cursor doble | `cursor: none` en el canvas durante `playing`; restaurar en pausa/menú. |
| P0 | Aim pad muerto en free/boss | En `nudgeReticle`, actualizar `pointer.x/y` además de `reticleTarget`, o consumir un delta en `updateFlight`. |
| P0 | Roll sin stat | `this.rollCooldown = this.shipDef.rollCooldown`; mostrar recarga en UI; usar `canRoll`. |
| P0 | Q/E documentados y no implementados | Implementar aceleración/retroceso en free/boss o eliminar de README y ayuda. |
| P1 | Fuga de arena | Marcar `userData.disposeOnReset` en domo, anillos de arena y mallas del jefe, o liberar explícitamente. |
| P1 | Shake dependiente de FPS | `this.shake = Math.max(0, this.shake - dt * 2.7)` (ajustar constante). |
| P1 | 10 Hz de re-render | Emitir solo si cambió un valor; separar HUD en componentes memoizados; sacar `bestFor` del render. |
| P1 | Asignaciones por frame | Reutilizar vectores/arrays en `hitscan`, `aimDir`, `enemyTargets`; pool de bolts/tracers/partículas. |
| P1 | Sin fallback WebGL | Comprobar `WebGLRenderingContext`/crear renderer en try/catch; UI de error con botón de reintento. |
| P1 | Sin pausa al ocultar pestaña | En `visibilitychange`, pausar simulación y audio; al volver, overlay de reanudar. |
| P2 | Música pesada | Recomprimir a Opus/M4A; `preload="metadata"`; cargar solo la pista del sector. |
| P2 | Sin OG image | Generar `og-image.png` 1200×630, añadir `og:image`, `twitter:image`, `og:url`. |
| P2 | Sin PWA | `manifest.webmanifest`, iconos, service worker, fullscreen; instalación en móvil. |
| P2 | Sin analítica | Eventos mínimos: `app_open`, `run_start`, `first_shot`, `first_kill`, `boss_reach`, `run_end`, `retry`, `settings_open`. |
| P3 | Sin backend | Funciones serverless + KV/Postgres para leaderboard, validación de score y retos diarios; después Devvit. |

---

## 8. Roadmap priorizado

### Sprint 0 — Percepción y fricción (2–4 días)

**Objetivo:** que la primera captura y los primeros 60 s parezcan un juego terminado.

- Arreglar el layout del menú (título, columnas, CTA sticky en móvil).
- Ocultar HUD en menú/resultado y limpiar el fondo.
- `cursor: none` en juego.
- Disparo mantenido + cola de ráfaga.
- Pausa real con Esc; abandonar solo con confirmación.
- Recarga de roll visible y usar `shipDef.rollCooldown`.
- Arreglar aim pad móvil.
- Implementar Q/E o retirarlos del texto.
- Reducir nave/tether y separar cámara.
- Shield regen tras 6 s sin daño.
- Fallback de WebGL + loading/error states.
- Quitar `user-scalable=no`.
- OG image y corregir copy de misiles.

**Criterio de aceptación:** una persona nueva puede abrir el juego, empezar, disparar, pausar y volver a jugar sin explicaciones externas; el menú no tiene solapamientos ni HUD filtrado.

### Sprint 1 — Game feel (1–2 semanas)

**Objetivo:** que disparar y esquivar se sienta bien.

- Hit marker, daño flotante, brackets de objetivo, vida de enemigos, kill confirm, popups.
- Muzzle flash, estelas, chispas, ondas de choque, hitstop y shake con dt.
- Roll con estela/sonido/invulnerabilidad visible.
- Indicador direccional de daño y estado crítico.
- Tutorial contextual de 20 s.
- Riel más corto (~25–35 s) y denso; barra de progreso al jefe.
- Núcleo expuesto anunciado y barra de jefe segmentada.
- Pantalla de resultado con stats, nuevo récord y reintento rápido.
- Ajustes básicos: volumen, sensibilidad, calidad.

**Criterio de aceptación:** en playtest, la mayoría describe el disparo como “satisfactorio” y llega al jefe sin perderse; la run media baja a 90–120 s.

### Sprint 2 — Contenido y meta (2–4 semanas)

**Objetivo:** que haya razones para una segunda y tercera run.

- 4–5 arquetipos de enemigo con roles claros.
- Eventos y *set pieces* por sector (tormenta de asteroides, pasillo de neón, tormenta de hielo).
- Jefes con 2–3 fases, ataques nombrados y weak points.
- Medallas, logros, leaderboard local, racha diaria.
- Tarjeta de resultado compartible y Web Share.
- Modo práctica / free flight con contratos.
- Soporte gamepad, pointer lock opcional y aim assist configurable.
- Modo landscape móvil, safe areas y auto-fire opcional.
- Accesibilidad: texto escalable, reducir movimiento, paletas daltónicas, foco visible.

**Criterio de aceptación:** 2,5+ runs por sesión, retry >45 %, D1 >20 % en una muestra pequeña.

### Sprint 3 — Plataforma y retención (4–8 semanas)

**Objetivo:** convertir el arcade en un hábito diario.

- Backend de leaderboard diario/semanal con validación de score.
- Retos diarios/semanales, ghosts o replays.
- Integración Devvit/Reddit real (login, comentario, validación) o eliminar la promesa.
- PWA instalable/offline y pantalla completa.
- Analítica de embudo y A/B de onboarding.
- Pipeline de contenido: nuevos sectores, mutadores, temporadas.
- Optimización de rendimiento con presupuesto medido en dispositivos reales.

---

## 9. Backlog concreto (P0/P1) y archivos

| Prioridad | Cambio | Archivo(s) |
|---|---|---|
| P0 | Ocultar HUD si `status !== 'playing'` | `src/App.tsx` 170–248 |
| P0 | Corregir solapamiento del título | `src/styles.css` 370–383, 758–781 |
| P0 | CTA sticky y una columna en móvil | `src/styles.css` 1036–1111 |
| P0 | `cursor: none` en canvas jugando | `src/styles.css` 54–58 + clase de estado |
| P0 | Disparo mantenido | `src/game/game.ts` 1415–1431, 1900–1915 |
| P0 | Pausa y confirmación de abandono | `src/App.tsx` 109–118; `src/game/game.ts` 373 |
| P0 | Roll con cooldown de nave y UI | `src/game/game.ts` 442–446; `src/App.tsx` 271–281 |
| P0 | Arreglar aim pad | `src/App.tsx` 252, 444–469; `src/game/game.ts` 432–436 |
| P0 | Q/E o documentación | `src/game/game.ts` 1704–1726; `README.md` 59 |
| P0 | Escala de nave y tether | `src/game/game.ts` 299, 1774; `ships.ts` |
| P1 | Shield regen | `src/game/game.ts` 94, 1597–1609 |
| P1 | Feedback de impacto | `src/game/game.ts` `fireLaser`, `damageDrone`, `damageBoss` |
| P1 | Anuncio de núcleo expuesto | `src/game/game.ts` 1356–1369; `src/App.tsx` 223–235 |
| P1 | Fallback WebGL/errores | `src/App.tsx` 79–86 |
| P1 | Liberar geometrías de arena/jefe | `src/game/game.ts` 521–545, 861–964 |
| P1 | Emitir solo cambios / memoizar HUD | `src/game/game.ts` 1819–1848; `src/App.tsx` |
| P1 | OG image + meta correcta | `index.html` 15–25; `public/` |
| P1 | Analítica mínima | nuevo `src/lib/analytics.ts` |
| P2 | Recompresión de audio | `public/audio/*.mp3` |
| P2 | PWA | `public/manifest.webmanifest`, service worker |
| P2 | Leaderboard/backend | nuevo `api/` + almacenamiento |
| P2 | Devvit | capa aparte; no bloquear el core |

---

## 10. Métricas para saber si funciona

**Producto**

- Tiempo hasta el primer disparo: **< 5 s** desde el menú.
- Tiempo hasta la primera baja: **< 20 s**.
- Finalización del tutorial: **> 80 %**.
- Llegada al jefe: **> 50 %** de runs nuevas.
- Retry tras morir: **> 45 %**.
- Runs por sesión: **> 2,5**.
- D1 / D7: **> 20 % / > 7 %** en una muestra inicial.
- Duración media de run: **90–120 s**.

**Rendimiento**

- 60 fps estables en un móvil de gama media (objetivo: 16,6 ms/frame; p95 < 20 ms).
- Carga inicial < 2,5 s en 4G; primer *input* < 1 s tras el menú.
- JS inicial < 250 KB gzip (hoy la UI va bien; vigilar el chunk de Three.js).
- Sin crecimiento de memoria tras 20 reinicios de run.
- Audio total < 4 MB para ambas pistas.

**Accesibilidad**

- Todo texto de HUD ≥ 12 px y contraste AA.
- Pausa disponible en todo momento.
- Juego completo con teclado + ratón y con gamepad.
- Zoom del navegador permitido.
- Opción de reducir movimiento/sacudida.

---

## 11. Qué no haría todavía

- **No añadir más sectores.** Ya hay 5; el problema no es cantidad, es que el primero no engancha.
- **No reescribir el motor.** Three.js + React es suficiente para este alcance.
- **No meter multijugador ni monetización.** Antes hay que demostrar retención con el loop single-player.
- **No apostar por postprocesado pesado.** En un juego web, la legibilidad y el frame rate venden más que el bloom.
- **No prometer en el marketing lo que no existe** (misiles, integración Reddit) hasta implementarlo.

---

## 12. Recomendación final

El juego tiene una **base sólida y una idea potente** (sector diario + arcade aéreo + jefe). Lo que falta es convertir esa base en una experiencia **legible, táctil y con consecuencias**.

Orden de ataque recomendado:

1. **Quitar la fricción rota:** menú, HUD, cursor, pausa, móvil, disparo mantenido. (Sprint 0)
2. **Dar juice:** impacto, muerte, roll, daño, combo. (Sprint 1)
3. **Comprimir el ritmo:** 25–35 s de riel denso, jefe claro, resultado con stats. (Sprint 1)
4. **Dar meta:** medallas, récords, desbloqueos, reto diario y compartir. (Sprint 2)
5. **Abrir la plataforma:** leaderboard, PWA, Devvit, analítica. (Sprint 3)

Si se implementa solo el Sprint 0 y el Sprint 1, la percepción cambia por completo: el mismo juego parecerá **otro juego**, sin tocar la arquitectura.

### Decisiones que conviene cerrar antes de implementar

1. **Identidad del loop:** ¿arcade de puntuación diario (recomendado) o arenero de vuelo libre con misiones?
2. **Plataforma prioritaria:** ¿escritorio con móvil como secundario, o móvil primero? Cambia el diseño de controles y HUD.
3. **Reddit/Devvit:** ¿es un objetivo real de producto o se elimina la promesa y se apunta a web independiente?
4. **Arte:** ¿se mantiene el low-poly procedural (más rápido y barato) o se invierte en modelos GLTF con PBR?
5. **Alcance del siguiente paso:** ¿solo Quick Wins (Sprint 0) o un vertical slice completo de un sector con el nuevo game feel (Sprint 0 + 1)?

---

### Anexo: evidencias rápidas

- Capturas originales y anotadas en `docs/analisis/`.
- El README promete Q/E y recarga de roll por nave; el código no los implementa (`README.md` 52–63; `game.ts` 442–446, 1704–1726).
- El `index.html` promete misiles de fijación; no hay sistema de misiles (`index.html` 15–25).
- El `og:image` no existe y el cursor nativo no se oculta.
- Los `.gltf` de la raíz son placeholders de ~850 bytes y no se cargan.
