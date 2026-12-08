# Space Revolution: Sector-X

Arcade 3D de combate aéreo: fase de riel con retícula de alcance limitado, cinco guardianes por sector,
asalto a la nave capital con puertas de trivia, y un jefe final de tres fases. Three.js renderiza el
juego y React la interfaz (HUD, menús, selección de sector y nave, controles táctiles).

## Jugar

- **https://air-break.duckdns.org** (dominio propio)
- **https://aerobreaker.vercel.app**
- **Reddit:** post interactivo de Devvit en `r/space_revolution_dev` (subreddit de prueba privado;
  solo la cuenta propietaria de la app puede abrirlo).

## Ejecutar

```bash
npm install
npm run dev      # http://localhost:5173
npm run build    # tsc + bundle a dist/
```

## Sectores

| Sector | Dificultad | Escenario | Peligro del entorno | Jefe final |
| --- | --- | --- | --- | --- |
| Tutorial | ▮ | Campo de pruebas plano con guía paso a paso | — | Training Core |
| Kepler Belt | ▮ | Cinturón de asteroides, anillos y escombros | Escombros y rocas que caen del campo | Debris Skull |
| Neon Prime | ▮▮ | Ciudad futurista entre rascacielos y letreros | Cascotes de las torres y escombros | Neon Skull |
| Ice Rings | ▮▮▮ | Túnel glaciar bajo la aurora | Carámbanos que se desprenden del techo | Glacial Skull |
| Lava Falls | ▮▮▮ | Corredor infernal sobre el río de lava | Bolas de fuego que saltan del río | Cinder Skull |
| Acid Rivers | ▮▮▮ | Cuenca tóxica entre agujas volcánicas | Glóbulos de ácido lanzados desde el río | Toxic Skull |
| Oasis | ▮▮ | Ruinas de arenisca de una ciudad hundida | Bloques y escombros de las columnas | Sandstone Skull |

Cada sector encadena cinco guardianes con tramos de riel entre ellos. Al caer el último se aborda la
nave capital: dos puertas de seguridad que se abren resolviendo una trivia de Reddit, extracción y el
jefe final en forma de calavera temática de tres fases. El tutorial se queda en el riel, con un único
jefe de práctica y sin peligros ambientales.

El contenido se genera con semilla derivada de la fecha UTC, así que cada sector es idéntico para
todos los jugadores del día. El récord se guarda por sector en `localStorage`.

## Música

| Pista | Archivo | Suena en |
| --- | --- | --- |
| Asteroid Field Sprint | `public/audio/asteroid-field-sprint.mp3` | Kepler Belt y Tutorial |
| Skyline Ascent | `public/audio/skyline-ascent.mp3` | Neon Prime |
| Beacon in the Frost | `public/audio/beacon-in-the-frost.mp3` | Ice Rings |
| One Heart Left | `public/audio/one-heart-left.mp3` | Lava Falls |
| Acid Swamp Sprint | `public/audio/acid-swamp-sprint.mp3` | Acid Rivers |
| Beneath the Monolith | `public/audio/beneath-the-monolith.mp3` | Oasis |
| Silent Hull Entry | `public/audio/silent-hull-entry.mp3` | Asalto a la nave capital y finale |

Suena en bucle durante la partida y se detiene al volver al menú o al terminar la misión. El botón de
silencio del HUD pausa también la música y la reanuda al reactivar el sonido (el estado se guarda). Los
MP3 se sirven en streaming y solo se descargan al empezar una partida; no se cargan en el menú.

## Naves

| Nave | Rol | Escudos | Daño | Cadencia | Velocidad |
| --- | --- | --- | --- | --- | --- |
| Vanguard | Equilibrada | 100 | 9 | 0.085 s | 1.00× |
| Lancer | Interceptor | 78 | 7.5 | 0.07 s | 1.22× |
| Bulwark | Asalto pesado | 142 | 12 | 0.115 s | 0.84× |

Mantener el gatillo dispara en continuo; un clic corto sigue lanzando la ráfaga de 3 disparos. El cañón
acumula calor con cada disparo y, al llegar al 100 %, entra en sobrecalentamiento y hay que dejar
que enfríe. Las naves también cambian el enfriamiento, el radio de giro y la recarga del barrel roll.

## Controles

- **Vuelo:** el ratón apunta y desplaza la nave hacia el cursor (también se puede volar solo con
  `WASD`/flechas), clic izquierdo mantenido para disparar (vigila el calor del cañón), `Shift` para
  boost, `Espacio`/`Q` para barrel roll (0,5 s de invulnerabilidad), `R`/`F` para misiles
  teledirigidos y `C` para la vista de cabina. `Esc`/`P` pausa y el juego se pausa solo al cambiar
  de pestaña.
- **Táctil:** joystick izquierdo para girar, arrastre en la mitad derecha para apuntar, botones de
  disparo, boost y roll. La nave avanza sola.
- **Ajustes:** calidad, bloom, reducir movimiento y niveles de música/efectos; el estado del sonido
  se recuerda entre visitas.

## Qué está implementado

- **Fase de riel:** avance automático, control X/Y dentro del corredor, cámara en tercera persona con
  seguimiento suave y balanceo de la nave según la velocidad lateral; cinco guardianes por sector con
  interludios de riel.
- **Retícula con tether:** el cursor se limita a un radio alrededor de la nave; si el blanco queda
  fuera hay que pilotar hacia él. El radio se amplía en el domo para encuadrar al jefe.
- **Drones por tema:** cada sector tiene su propia silueta de dron (placas, crestas, aletas y ojo
  retintado) y su propia cadencia de disparo y patrón de vuelo.
- **Peligros ambientales:** carámbanos en Ice Rings, escombros en Kepler/Neon/Oasis y bolas de fuego
  o de ácido que saltan del río en Lava Falls y Acid Rivers. Impactan con salpicadura y daño en área.
- **Ciudad futurista:** rascacielos instanciados con banda de neón, skyline lejano, suelo con rejilla,
  pasillos de luz y carteles luminosos colocados al borde del carril, mirando al jugador; los lemas
  del skyline solo aparecen en torres visibles desde el corredor.
- **Asalto y finale:** abordaje de la nave capital a pie, dos puertas de seguridad con trivia de
  Reddit (cada fallo despliega drones) y huida hasta el jefe final de tres fases.
- **Selección de nave 3D:** las pestañas **Sectores** y **Hangar** muestran cada mapa y cada casco;
  al elegir nave, el hangar del menú carga su modelo vestido desde `public/models/` (`scout`,
  `intercept` y `heavy`, convertidos de los glTF del proyecto). Los mapas de cada sector son las
  imágenes de `public/maps/` (`space`, `city`, `ice`, `lava`, `acid`, `oasis` y `tutorial`).
- **Jefes:** dos modelos (núcleo y acorazado) con ataques telegrafiados, ráfaga dirigida, anillo
  radial con hueco, láser rotatorio en Fase 2, exposición del núcleo (daño ×1.7 durante 2,2 s) y
  drones de apoyo que aparecen al bajar la vida.
- **Audio:** efectos 100 % sintetizados con WebAudio (láser, impactos, explosiones, anillos,
  sobrecalentamiento, avisos del jefe y zumbido de motores) más una pista musical en bucle por tema
  (seis sectores + el asalto a la nave). Todo respeta el botón de silencio persistente.
- **HUD:** escudos por porcentaje con parpadeo crítico, calor del cañón, puntuación, combo, barra del
  jefe con fase, sector y nave activos; pantalla de resultado con medalla (S/A/B/C), rango, precisión,
  anillos, bajas, combo máximo y botón de trofeo para Reddit.
- **Táctil y responsive:** joystick, aim pad, botones de fuego y roll, menú con scroll en pantallas
  pequeñas.

## Integración con Reddit (Devvit)

`npm run build:devvit` genera el cliente en `dist/client` y el servidor Hono en `dist/server/index.cjs`.
`devvit.json` declara los dos entrypoints (`index.html` y `game.html`), el trigger `onAppInstall` y el
ítem de menú de moderador que crea un post nuevo.

- `GET /api/identity`: devuelve la cuenta de Reddit y el post activo (`context` + `reddit`).
- `POST /api/trophy`: valida el sector, sube la imagen con `media.upload` y publica el trofeo como
  comentario en el post con `reddit.submitComment`. Lo usa el botón de trofeo del resultado cuando el
  juego corre dentro de Reddit; en la web abierta el trofeo solo se descarga.
- Los fallos de sesión o de permisos responden con JSON de error tipado (`/api/*`), nunca con un
  comentario a medias.

```bash
npm run devvit:dev                       # devvit playtest en r/space_revolution_dev
npm run devvit:upload                    # typecheck del servidor + devvit upload
npx devvit install space_revolution_dev  # instala la última versión subida
```

## Despliegue

Producción corre en Vercel (proyecto `aerobreaker`) como sitio estático servido desde `dist/`:

```bash
vercel --prod
```

`vercel.json` fija el build de Vite, el fallback SPA a `index.html` y caché inmutable de un año para
`/assets/*` (el HTML se revalida siempre, así los hashes nuevos llegan solos).

El subdominio `air-break.duckdns.org` se apunta con un registro A a `76.76.21.21` mediante la API de
DuckDNS (no admite CNAME, por eso se usa la IP anycast de Vercel):

```bash
curl "https://www.duckdns.org/update?domains=air-break&token=<token>&ip=76.76.21.21"
```

Si Vercel cambia la IP anycast hay que repetir esa llamada con la nueva IP.

### Optimización web

- El motor 3D vive en chunks aparte (`three` + `game`) que se cargan al montar la escena: el primer
  paint solo descarga ~76 kB gzip (React + UI) en vez de 211 kB.
- Three.js queda en un chunk propio con hash, cacheado de forma inmutable entre desploys.
- La ciudad usa `InstancedMesh` para cientos de torres y bandas de neón con una sola llamada de dibujo
  por grupo.
- La música usa `HTMLAudioElement` (streaming por rangos, ~4 MB por pista) en vez de decodificar el MP3
  entero en memoria; solo se descarga la pista del sector elegido.
- `index.html` incluye metadatos de descripción/Open Graph, `theme-color`, `color-scheme: dark` y
  favicon SVG embebido (sin peticiones extra).

## Limitaciones conocidas

- Sin tabla de clasificación ni comparación entre jugadores: el récord se guarda por sector en
  `localStorage` y el puntaje no se valida en servidor, así que no es anti-trampas.
- El trofeo de Reddit solo se publica dentro de un post de Devvit; en la web abierta se descarga.
- La ciudad no tiene colisión con los edificios: se prioriza la legibilidad del corredor.
- No hay música dinámica por fase del jefe; cada sector usa una pista fija en bucle.
- Rendimiento no medido en móvil real; el renderer usa `antialias: false` y geometría compartida.
