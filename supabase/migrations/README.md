# Base de datos de Fuerza (Supabase, proyecto "fuerza", región São Paulo)

Migraciones aplicadas desde Claude (2026-12-03):

1. `fuerza_esquema_inicial`: tablas `datos` (perfil, plan, preferencias, listas), `dias` (historial diario),
   `ia_uso` (consultas de IA por día), reglas RLS por usuario, bucket privado `fotos` (carpeta por usuario)
   y función `ia_sumar` (solo service_role).
2. `datos_claves_app`: claves permitidas en `datos`.
3. `ia_tope_global`: tope diario de 600 consultas de IA entre todos los usuarios.

La función Edge `coach` (supabase/functions/coach) necesita el secreto `ANTHROPIC_API_KEY`.
