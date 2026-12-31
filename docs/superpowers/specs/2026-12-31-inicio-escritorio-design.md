# Inicio de la App en la compu — diseño (entrega 1)

**Por qué:** en la compu el Inicio era una columna de 1040 px con accesos repetidos; Marcos quiere aprovechar el espacio y que se vea más profesional. Aprobó el boceto el 31-dic-2026.

**Qué:** desde 900 px, menú azul oscuro con los 4 sistemas más usados y el usuario abajo; cabecera con buscador y cuatro cifras; sistemas a la izquierda; "Te está esperando" y "Últimos avisos" a la derecha (una sola columna por debajo de 1180 px).

**No cambia:** el celular, los logos, los íconos, los permisos ni el backend. Sin modo oscuro, sin rojo contra verde, sin plata a la vista.

**Enfoques:** solo reacomodar (rápido, sigue siendo una pantalla de accesos); tablero con mapa y gráficos (repite Dashboard y TV); **boceto elegido**: tablero de trabajo.

**Datos:** `/api/tv` (máquinas, obras, asfalto; ya es público para la TV) y Open-Meteo, solo en la compu y guardados 10 min. Si uno falla, su cifra no aparece; nunca se inventa un número. Día sin máquinas: se muestran las de los últimos 7 días, con ese rótulo. "Más usados" sale del registro local de cada navegador.

**Permisos (pedido de Marcos, 31-dic):** cada cifra la ve solo quien tiene un sistema de donde sale: máquinas y obras → INGECOV, MANTENIMIENTO o TARJAS; asfalto → ASFALTO; el clima, todos.

**Entrega 2 (aparte):** pedidos para autorizar de Compras en "Te está esperando".

## Plan
1. `shell/tablero.js`: `cifras(tv, clima)`, `filtrar(mods, texto)`, `masUsados(mods, uso, n)`, `traer()`; pruebas en `tests/tablero.test.mjs`.
2. `index.html`, `styles.css`, `app.js`: estructura, estilo desde 900 px y enganche.
3. Versiones `?v=` y caché del SW; `scripts/inicio-local.mjs` para verlo con un usuario de prueba.
4. Verificar en 375, 1024, 1440 y 1920 px.
