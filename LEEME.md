# ClipIA Auto

Tú pones los canales. GitHub detecta los videos nuevos y los más virales, saca los clips verticales con subtítulos, les escribe el título y los deja programados en tu canal de YouTube. Tu PC solo se usa una vez, para montarlo.

## Montarlo (una sola vez)

1. Descomprime `automatizacion-github.zip` dentro de esta carpeta, para que aparezca `.github`.
2. Haz el ajuste "En producción" de abajo y después conecta tu YouTube en ClipIA, sección Cuenta.
3. En ClipIA abre **Automático**, agrega tus canales y pulsa **Subir a GitHub y encender**.
4. En la ventana negra entra a GitHub y elige público o privado.

Al terminar puedes apagar el PC. Sin abrir ClipIA también se puede: doble clic en `EMPEZAR.bat`.

**Público o privado.** En público, GitHub no cobra ni limita los minutos y tienes página web con el calendario, pero cualquiera puede ver tu lista de canales y lo programado. En privado solo lo ves tú, con 2.000 minutos gratis al mes. Tus claves no se ven en ninguno de los dos.

## Usarlo

- **Agregar canales, también desde el celular:** en la página del calendario pega uno por línea y pulsa Continuar. En privado: tu repositorio > Issues > New issue > Agregar o quitar canales.
- **Ver el calendario:** la página web, o `CALENDARIO.md` en el repositorio.
- **Ver qué está haciendo:** pestaña Actions del repositorio.

Trabaja cada 4 horas y cada vez que agregas canales. Si el calendario está lleno, termina en segundos.

## Dos ajustes de Google que importan

**Pasar tu app a "En producción".** En [console.cloud.google.com](https://console.cloud.google.com): APIs y servicios > Pantalla de consentimiento de OAuth > Público > Publicar app. En "Pruebas" el permiso se vence cada 7 días y el automático se detiene.

**Auditoría de la API.** Lo que suben las apps creadas después del 28 de julio de 2020 que Google no ha auditado queda en privado. Se pide [en este formulario](https://support.google.com/youtube/contact/yt_api_form). Si te pasa, el sistema deja de subir y lo avisa en el calendario; los clips se descargan desde Actions, dentro de cada vuelta.

Si no tienes app de Google, sigue `server/CONECTAR-YOUTUBE.md` de tu ClipIA hasta tener Client ID y Client secret.

## Si YouTube no deja descargar desde GitHub

Pasa con frecuencia y depende de YouTube. El sistema lo reintenta solo en cada vuelta. Si el aviso no se quita:

- **Con Google Drive, sin usar tu PC:** para videos tuyos o de creadores que te dan permiso, pon los originales en una carpeta de Google Drive compartida como "cualquiera con el enlace" y agrega el enlace de la carpeta como si fuera un canal. Cada video que caiga ahí se convierte en clips.
- **Tu PC solo descarga (recomendado):** en ClipIA, sección Automático, pulsa "Encender descargas en este PC". Cada 3 horas baja los videos que GitHub pide y se los manda cifrados; los clips se hacen en la nube.
- **Tu PC hace todo:** `1-instalar.bat` y luego `6-automatico-en-mi-pc.bat`. Hace los cortes en segundo plano. Se apaga con el 7.

Los demás archivos numerados son para usarlo desde el PC; con GitHub no hacen falta.

## Permiso de cada canal

| Opción | Qué hace |
|---|---|
| Es mi canal | Usa todos los videos |
| El dueño me dio permiso | Usa todos y pone el crédito con enlace al original |
| Solo Creative Commons | Usa únicamente los videos que su autor publicó con esa licencia |

Tres avisos por derechos de autor cierran un canal de YouTube.

## Ajustes en `config.json` (se puede editar en GitHub)

| Ajuste | Para qué |
|---|---|
| `horarios` | Horas de publicación. Una hora = un clip al día |
| `diasPorDelante` | Con cuántos días de anticipación llena el calendario |
| `clipsPorVideo` | Máximo de clips por video |
| `videosPorEjecucion` | Videos que trabaja en cada vuelta |
| `viralDesde` | Cuántas veces debe superar las vistas normales de ese canal |
| `duracionVideo` | Duración en minutos de los videos que acepta |
| `formato` | `seguimiento` (sigue la cara), `recorte`, `desenfoque`, `dividido` |
| `finalSuscribete` | `true` agrega el cierre animado de suscribirse |

## Cómo se arma el título

Una IA gratis que corre dentro de GitHub propone cinco títulos a partir del título del video y de lo que se dice en el clip. Se descartan los que traen cifras que nadie dijo o hablan de otra cosa. Si ninguno sirve, se usa la mejor frase del clip más el tema del video.

## Cosas que conviene saber

- `.credenciales.json` es la llave de tu canal. No la compartas; ya está excluida de GitHub.
- Las condiciones de GitHub Actions están pensadas para proyectos de software; GitHub podría limitar un uso distinto.
