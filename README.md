# Space Revolution

Shooter espacial 3D arcade. Vuelas por sectores sobre rieles, derribas guardianes y abordas la nave
capital para pelear el jefe final a pie. Corre en el navegador y dentro de Reddit como post
interactivo (Devvit).

[Web](https://air-break.duckdns.org) · [Reddit](https://www.reddit.com/r/space_revolution_dev/) · [Repo](https://github.com/arturochs13-boop/space-revolution)

## Qué es el juego

- **Fase de riel:** la nave avanza sola. Tú apuntas con el ratón dentro de una retícula limitada,
  disparas, esquivas con barrel roll y lanzas misiles guiados.
- **Sectores:** tutorial, cinturón de asteroides, ciudad de neón, anillos de hielo, río de lava,
  cuenca de ácido y oasis. Cada uno tiene su escenario, sus peligros ambientales y sus drones.
- **Asalto a pie:** al caer el último guardián abordas la nave capital, resuelves dos puertas de
  trivia y huyes hasta el jefe de tres fases.
- **Progresión:** medallas S/A/B/C por precisión, combo y bajas. El contenido del día se genera con
  una semilla de la fecha UTC, así que todos los jugadores ven el mismo mapa.
- **Extras:** hangar con naves personalizables, trofeos diarios, multijugador, música por sector y
  controles táctiles.

## Tecnologías

| Área | Uso |
| --- | --- |
| TypeScript 5.9 | Todo el código |
| React 19 | Menús, HUD, hangar y pantallas |
| Three.js 0.182 + three.quarks | Motor 3D, partículas y efectos |
| Vite 7 | Build y servidor de desarrollo |
| Devvit 0.15 | App y post interactivo en Reddit |
| Hono | Servidor de la app de Reddit (`/api/*`, triggers) |
| PeerJS | Conexión del multijugador |
| simplex-noise | Terreno y detalles del escenario |
| WebAudio | Efectos de sonido sintetizados |

## Cómo jugar

- **Web:** https://air-break.duckdns.org
- **Reddit:** post de la app en `r/space_revolution_dev`.

### Controles

- **Vuelo:** ratón para apuntar, `WASD`/flechas como alternativa.
- **Disparo:** clic izquierdo mantenido. El cañón se calienta y entra en sobrecalentamiento.
- **Boost:** `Shift`. **Barrel roll:** `Espacio` o `Q` (invulnerable 0,5 s).
- **Misiles:** `R` o `F`. **Vista de cabina:** `C`. **Pausa:** `Esc` o `P`.
- **Táctil:** joystick izquierdo para girar, arrastre a la derecha para apuntar, botones de acción.

## Ejecutar en local

```bash
npm install
npm run dev        # http://127.0.0.1:5173
npm run build      # typecheck + bundle en dist/
```

## Estructura

```
src/
  App.tsx          menú, sesión y flujo de pantallas
  game/            motor 3D: vuelo, jefes, sectores, audio, hangar
  net/             multijugador: protocolo, sesión y transporte
  server/          servidor de Devvit (Hono)
  shared/          datos compartidos: hangar y trofeos
public/            modelos, mapas, audio y texturas
```

## Reddit (Devvit)

```bash
npm run build:devvit                     # cliente y servidor para Devvit
npm run devvit:dev                       # playtest en r/space_revolution_dev
npm run devvit:upload                    # sube una versión nueva
npx devvit install space_revolution_dev  # instala la última versión subida
```

## Despliegue

La web es un sitio estático de Vercel servido desde `dist/`:

```bash
vercel --prod
```

## Licencia

BSD-3-Clause.
