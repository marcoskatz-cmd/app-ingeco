# Apps en desarrollo (pestaña "Desarrollo")

Desde el 21-dic-2026 la App INGECO tiene una pestaña **Desarrollo** que ve solo quien desarrolla (Marcos, legajo 1).
Ahí están las apps que todavía se están diseñando: se abren dentro de la App como cualquier sistema, pero no
aparecen en Inicio ni a nadie más, aunque tenga el tilde en Admin o sea administrador.

## Sumar una app nueva
1. App INGECO → **Desarrollo** (barra de abajo en el celular, menú lateral en la compu).
2. **Sumar una app en desarrollo** → nombre y dirección (`https://…`, por ejemplo la de Vercel).
3. Si dentro de la App no carga (algunas páginas no se dejan mostrar adentro), elegir "En una pestaña aparte".

No hay que tocar código ni la planilla: queda guardado en MODULOS con `etapa = desarrollo`.

## Pasarla a oficial (diseño cerrado)
1. Misma pestaña → **Pasar a oficial** en la tarjeta de la app.
2. Aparece en Inicio. Marcos la sigue viendo; al resto se le da acceso en **Admin → Personas**, tildando el módulo.

**Sacar** la quita de la lista sin borrar nada (queda inactiva; se puede volver a sumar con la misma dirección).

## Cómo funciona por dentro
- Columna `etapa` en la hoja MODULOS (`desarrollo` o vacía). También se puede editar a mano en la planilla.
- Quién ve la pestaña: Script Property `DESARROLLADORES` de la plataforma (legajos separados por coma; por defecto `1`).
- Servidor: `ingeco-plataforma/sistemas/app` (acciones `dev_sumar`, `dev_oficial`, `dev_sacar`; ver `NOTAS.md`).
- Shell: `verDesarrollo()` en `shell/app.js`; Inicio filtra los módulos con `etapa === 'desarrollo'`.
