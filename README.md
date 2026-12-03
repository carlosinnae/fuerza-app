# Fuerza: gym y calorías

App web para entrenar y llevar calorías: plan semanal con videos 3D, comidas, agua, sueño, ayuno intermitente, progreso y avisos al celular.

- `public/`: la app (se publica tal cual en Netlify).
- `netlify/functions/push.mts`: guarda la suscripción a avisos de cada celular.
- `netlify/functions/push-tick.mts`: cada 15 minutos manda los avisos que tocan.

Para los avisos hace falta la variable de entorno `VAPID_PRIVATE_KEY` en Netlify.
