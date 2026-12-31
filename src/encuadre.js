// ---------------------------------------------------------------------------
// SMART AUTO-CROP — AI Face Tracking + Active Speaker Framing
// ---------------------------------------------------------------------------
// Convierte un video horizontal en vertical 9:16 SIN recortar a ciegas por el
// centro. Tres piezas, cada una resuelve un problema distinto:
//
//  1. AI Face Tracking: OpenCV (Haar cascades) detecta caras cuadro a cuadro
//     y las sigue como "pistas" en el tiempo (mismo Python que faster-whisper;
//     si no esta instalado, cae a recorte centrado y avisa — la app no se
//     rompe).
//  2. Active Speaker Framing: con 2+ caras en pantalla, se mide movimiento de
//     boca por pista Y se exige que haya sonido REAL en el audio del clip en
//     ese mismo instante (candado de audio, ver mas abajo) antes de decidir
//     quien esta hablando. Sin las dos señales de acuerdo, no se corona a
//     nadie — evita saltos falsos por parpadeos, giros de cabeza o silencios.
//  3. Smart Auto-Crop: el recuadro de recorte no siempre usa el alto completo
//     del video de origen. Si el plano es abierto y la persona se ve chica,
//     se achica el recuadro (zoom fijo por clip) para que la cara ocupe una
//     fraccion comoda del resultado final, y la camara tambien sigue el eje
//     vertical ademas del horizontal — asi no queda ni gente fuera de cuadro
//     ni un montón de espacio vacio arriba/abajo. Ver OBJETIVO_CARA mas abajo.
//
// La camara se queda quieta mientras la persona no se salga de la zona
// segura, para que no de sensacion de temblor, y siempre se anima suave
// (nunca un salto duro).
//
// CANDADO DE AUDIO — antes, "quien habla" salia solo de cuanto se mueve la
// boca en la imagen. El problema es que un parpadeo, un giro de cabeza o
// masticar chicle mueve esa zona igual que hablar, y la camara saltaba a la
// persona equivocada sin que nadie hubiera dicho una palabra. Ahora se saca
// tambien la energia real del audio en ese mismo instante (pcmDelTramo +
// energiaPorCuadro) y se exige que HAYA sonido de verdad antes de coronar a
// alguien como el que habla: sin audio, ningun movimiento de boca cuenta. Si
// por lo que sea no se puede leer el audio, se sigue exactamente igual que
// antes (audio null = candado siempre abierto).
//
// OJO con como se mide "hay sonido": la primera version comparaba cada cuadro
// contra el PICO mas alto del tramo, y eso se rompe con la voz humana — basta
// una consonante fuerte o una risa para que el pico se dispare, y entonces
// TODA la voz normal del resto del clip queda por debajo del umbral. El
// candado se quedaba cerrado casi siempre y la camara terminaba encuadrando
// el punto vacio entre las dos personas (el promedio de caras cuando nadie
// "gana" el turno). La correccion: el umbral se calcula con percentiles
// (piso = percentil 30, techo = percentil 90 del PROPIO tramo) en vez de
// contra el maximo — un solo pico aislado ya no arruina la escala.
//
// SMART AUTO-CROP (zoom) — la primera version de esto se probo y se saco: el
// zoom quedo bien calculado pero se agrego junto con el seguimiento vertical
// sin que el usuario lo hubiera pedido, y volvio con el pedido explicito de
// "solo enfoque, sin zoom". Esta version lo trae de vuelta con un ajuste mas:
// si la cara detectada con confianza es DEMASIADO chica (CARA_MIN_CONFIABLE),
// no se confia en esa medida para decidir el zoom — puede ser ruido del
// detector, no una persona de verdad lejos de camara — y se cae a sin-zoom en
// vez de arriesgar un acercamiento raro basado en un dato flojo.

import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { TMP_DIR, ROOT } from './config.js';
import { run, findPython } from './pipeline.js';

// Los clasificadores viajan con el proyecto para no depender de la version de
// OpenCV instalada. Ver vendor/cascadas/LEEME.txt.
export const CASCADAS_PROPIAS = path.join(ROOT, 'vendor', 'cascadas');

export const FPS_ANALISIS = 4;        // cuadros por segundo que se analizan
export const ANCHO_ANALISIS = 640;    // se analiza en pequeño: mucho mas rapido

// Zona segura: mientras la cara siga dentro de este porcentaje central del
// encuadre, la camara NO se mueve. Es la diferencia entre "edicion" y "mareo".
export const ZONA_SEGURA = 0.18;
// La camara SIEMPRE deriva despacio hacia la persona, aunque este dentro de la
// zona segura. Sin esto el encuadre se queda congelado y luego pega un tiron:
// se nota como "a veces sigue y a veces no". Con la deriva el movimiento es
// continuo y no se percibe el momento en que empieza.
export const DERIVA = 0.055;
// Cuando la cara SI se sale de la zona segura, la persigue con esta energia.
export const SUAVIDAD = 0.28;
// ...pero nunca mas rapido que esto (fraccion del ancho del encuadre por
// segundo). Es el tope que evita el barrido brusco.
export const VELOCIDAD_MAX = 0.60;
// Histeresis: una vez que la camara arranca, no se detiene hasta que la cara
// vuelve casi al centro. Sin esto la camara se para en cuanto la cara roza el
// borde de la zona segura y queda descuadrada, o peor, tiembla en el limite.
export const ZONA_REPOSO = 0.05;
// Cuanto se anticipa la camara al movimiento de la persona (0 = nada).
// Sin esto la camara SIEMPRE va por detras: solo reacciona al error ya
// cometido, asi que mientras alguien camina se queda arrastrando un retraso
// fijo y la cara acaba pegada al borde. Prediciendo hacia donde va, el
// encuadre se mueve CON la persona en vez de perseguirla.
export const ANTICIPACION = 0.85;
// Pixeles de origen por debajo de los cuales dos claves se consideran iguales.
export const TOLERANCIA_CLAVE = 3;

// ---------------------------------------------------------------------------
// Smart Auto-Crop (zoom)
// ---------------------------------------------------------------------------
// Que fraccion del alto final deberia ocupar la cara. Si la cara detectada es
// mas chica que esto, se achica el recuadro de recorte (manteniendo 9:16)
// hasta acercarse a esta fraccion — nunca mas alla de ZOOM_MIN.
export const OBJETIVO_CARA = 0.24;
// Tope de acercamiento: 0.42 significa que el recuadro nunca baja de un 42%
// del alto original, para no terminar con un plano tan cerrado que un
// movimiento normal saque a la persona del cuadro.
export const ZOOM_MIN = 0.42;
// Piso de confianza: si la cara medida ocupa menos que esto del alto del
// video de origen, la medida no es confiable — puede ser ruido del detector
// (una deteccion falsa chiquita) y no una persona real lejos de camara. Por
// debajo de este piso NO se hace zoom: se usa el encuadre de alto completo,
// igual que si no hubiera deteccion de cara en absoluto.
export const CARA_MIN_CONFIABLE = 0.05;

// ---------------------------------------------------------------------------
// Energia de audio por cuadro, para el candado de "¿de verdad hay sonido?"
// ---------------------------------------------------------------------------
// Saca el audio crudo (PCM) del mismo tramo que se esta analizando, en la
// misma rejilla de tiempo que los cuadros de video (FPS_ANALISIS), y devuelve
// cuanto sonido crudo (RMS) hay en cada uno, SIN normalizar contra el pico:
// esa normalizacion fue el bug de la primera version (ver comentario de
// arriba). El umbral se decide en Python, con percentiles sobre estos mismos
// numeros crudos. No usa `run()` (la de pipeline.js) porque esa junta la
// salida como texto y un PCM binario se corrompe al pasar por una conversion
// de texto.
function pcmDelTramo(src, inicio, duracion) {
  return new Promise((resolve, reject) => {
    const p = spawn('ffmpeg', [
      '-y', '-ss', inicio.toFixed(3), '-i', src, '-t', duracion.toFixed(3),
      '-vn', '-ac', '1', '-ar', '16000', '-f', 's16le', 'pipe:1'
    ]);
    const trozos = [];
    let err = '';
    p.stdout.on('data', d => trozos.push(d));
    p.stderr.on('data', d => { err += d; if (err.length > 4000) err = err.slice(-2000); });
    p.on('error', reject);
    p.on('close', code => code === 0
      ? resolve(Buffer.concat(trozos))
      : reject(new Error(`ffmpeg (audio) terminó con código ${code}: ${err.slice(-400)}`)));
  });
}

function energiaPorCuadro(pcm, fps, totalCuadros) {
  const MUESTRAS_POR_SEG = 16000;
  const muestrasPorCuadro = Math.max(1, Math.round(MUESTRAS_POR_SEG / fps));
  const energias = [];
  for (let i = 0; i < totalCuadros; i++) {
    const desde = i * muestrasPorCuadro;
    const hasta = desde + muestrasPorCuadro;
    let suma = 0, n = 0;
    for (let m = desde; m < hasta; m++) {
      const offset = m * 2; // s16le: 2 bytes por muestra
      if (offset + 1 >= pcm.length) break;
      const v = pcm.readInt16LE(offset) / 32768;
      suma += v * v;
      n++;
    }
    energias.push(n ? Math.sqrt(suma / n) : 0);
  }
  return energias;
}

const RASTREO_PY = `
# Todo este guion esta envuelto en un try gigante a proposito: si algo falla,
# tiene que devolver un JSON explicando QUE fallo, nunca reventar con un
# traceback que el servidor solo puede mostrar a medias.
import sys, json, os, glob, traceback
try:
    # Windows manda cp1252 por defecto; Node lee la salida como utf-8.
    sys.stdout.reconfigure(encoding="utf-8")
except Exception:
    pass

def morir(clave, detalle=""):
    print(json.dumps({"error": clave, "detalle": str(detalle)[:1500]}))
    sys.exit(0)

try:
    import cv2
except Exception as e:
    morir("sin-opencv", e)

# OpenCV 5 saco CascadeClassifier del paquete "opencv-python" y lo dejo solo en
# "opencv-contrib-python" (guia oficial de migracion 4->5). En algunas compilaciones
# vive bajo cv2.xobjdetect. Se prueban los dos sitios antes de rendirse.
Cascada = getattr(cv2, "CascadeClassifier", None)
if Cascada is None:
    Cascada = getattr(getattr(cv2, "xobjdetect", None), "CascadeClassifier", None)
if Cascada is None:
    morir("sin-cascadeclassifier",
          "Tu OpenCV " + cv2.__version__ + " no trae CascadeClassifier. "
          "Solucion: pip uninstall opencv-python -y && pip install opencv-contrib-python")
try:
    import numpy as np
except Exception as e:
    morir("sin-numpy", e)

try:
    carpeta = sys.argv[1]
    archivos = sorted(glob.glob(os.path.join(carpeta, "*.jpg")))
    if not archivos:
        morir("sin-cuadros")

    # Energia de audio por cuadro (ver pcmDelTramo/energiaPorCuadro en encuadre.js).
    # Si no existe el archivo (fallo al sacar el audio, o video sin pista de
    # audio), energias queda en None y el candado de abajo no bloquea nada:
    # se sigue tal cual se hacia antes de este cambio.
    energias = None
    try:
        with open(os.path.join(carpeta, "audio.json"), "r", encoding="utf-8") as f:
            energias = json.load(f)
    except Exception:
        energias = None

    # Umbral ADAPTADO a este tramo, no un numero fijo. piso = nivel de "casi
    # silencio" del propio clip (percentil 30: respiros, pausas entre
    # palabras); techo = nivel de voz normal (percentil 90 — a proposito NO el
    # maximo, para que un solo pico no arruine la escala, que fue el bug de la
    # primera version). El umbral vive un poco por encima del piso.
    UMBRAL_AUDIO = None
    if energias:
        arr = np.array(energias, dtype=np.float64)
        piso = float(np.percentile(arr, 30))
        techo = float(np.percentile(arr, 90))
        rango = techo - piso
        # Si el tramo es casi parejo (todo silencio o todo con el mismo
        # volumen de fondo), no hay como distinguir "habla" de "no habla" por
        # audio: mejor no filtrar nada que filtrar con un umbral inventado.
        if rango > piso * 0.15 + 1e-4:
            UMBRAL_AUDIO = piso + rango * 0.18

    # De donde salen los clasificadores. Se mira PRIMERO la carpeta que viene
    # con ClipIA: las ruedas de opencv-python 5.0.0.93 traen cv2/data vacia
    # (bug abierto opencv-python#1244) y el seguimiento moria al actualizar.
    candidatas = []
    if len(sys.argv) > 3 and sys.argv[3]:
        candidatas.append(sys.argv[3])
    try:
        candidatas.append(cv2.data.haarcascades)
    except Exception:
        pass

    base = None
    for c in candidatas:
        if c and os.path.isdir(c) and os.path.exists(os.path.join(c, "haarcascade_frontalface_default.xml")):
            base = c
            break
    if base is None:
        morir("sin-cascadas",
              "No se encontraron los .xml de OpenCV. Buscado en: " + " | ".join(str(c) for c in candidatas))

    def cargar(nombre):
        ruta = os.path.join(base, nombre)
        if not os.path.exists(ruta):
            return None
        try:
            c = Cascada(ruta)
        except Exception:
            return None
        try:
            return None if c.empty() else c
        except Exception:
            return None

    # Varios detectores: "alt2" es el mas sensible de frente, "default" el mas
    # estricto y "profile" cubre las cabezas giradas. El de torso va aparte, como
    # ultimo recurso: devuelve una caja enorme que, mezclada con las demas, se
    # comeria las caras de verdad al quitar duplicados.
    CARAS = [d for d in (
        (cargar("haarcascade_frontalface_alt2.xml"), 1.08, 4),
        (cargar("haarcascade_frontalface_default.xml"), 1.10, 5),
        (cargar("haarcascade_profileface.xml"), 1.12, 4),
    ) if d[0] is not None]
    TORSO = cargar("haarcascade_upperbody.xml")

    def solape(a, b):
        ax0, ay0, ax1, ay1 = a[0], a[1], a[0] + a[2], a[1] + a[3]
        bx0, by0, bx1, by1 = b[0], b[1], b[0] + b[2], b[1] + b[3]
        ix = max(0, min(ax1, bx1) - max(ax0, bx0))
        iy = max(0, min(ay1, by1) - max(ay0, by0))
        inter = ix * iy
        if inter == 0:
            return 0.0
        # Se compara contra la caja MAS PEQUEÑA: asi una deteccion grande que
        # contiene a otra cuenta como duplicada, pero dos caras separadas no.
        return inter / min(a[2] * a[3], b[2] * b[3])

    def caras(gris, crudo):
        fuera = []
        # Se prueba sobre la imagen ecualizada y sobre la cruda: la ecualizacion
        # ayuda con poca luz pero estropea los planos ya bien expuestos.
        # Se recorren SIEMPRE las dos versiones y se unen los resultados. Parar en
        # la primera que encuentre algo era un error: con luz despareja, la version
        # ecualizada ve una cara y pierde la otra, y la segunda persona desaparecia.
        for imagen in (gris, crudo):
            for det, escala, vecinos in CARAS:
                for (x, y, w, h) in det.detectMultiScale(imagen, escala, vecinos, minSize=(26, 26)):
                    fuera.append((int(x), int(y), int(w), int(h)))

        # Solo si no se vio ninguna cara se recurre al torso: sirve para los tramos
        # en los que la persona esta de espaldas o tapandose la cara.
        if not fuera and TORSO is not None:
            for (x, y, w, h) in TORSO.detectMultiScale(gris, 1.10, 4, minSize=(60, 60)):
                # El torso incluye el cuerpo; la cabeza esta en su parte alta.
                fuera.append((int(x + w * 0.25), int(y), int(w * 0.5), int(h * 0.45)))

        # Quita duplicados: dos detectores suelen ver la misma cara.
        limpio = []
        for c in sorted(fuera, key=lambda b: -b[2] * b[3]):
            if any(solape(c, o) > 0.45 for o in limpio):
                continue
            limpio.append(c)
        return limpio

    # Cada cara detectada se asocia a una "pista" para poder medir el movimiento de
    # su boca a lo largo del tiempo. La caja de la pista se suaviza: si se usara la
    # deteccion cruda, el temblor del propio detector se confundiria con hablar.
    pistas = []
    salida = []
    ancho = alto = 0
    ultimo_hablante = None
    racha = 0

    VENTANA = 6        # muestras (~1.5 s) sobre las que se mide la actividad
    VENTAJA = 1.5       # cuanto debe superar el candidato al segundo para ser "el que habla"
    RACHA_MIN = 3       # muestras seguidas ganando antes de cambiar el encuadre

    def parche(crudo, p):
        # Boca: banda central-inferior de la caja SUAVIZADA de la pista.
        x, y, w, h = p["sx"], p["sy"], p["sw"], p["sh"]
        bx0, bx1 = int(x - w * 0.25), int(x + w * 0.25)
        by0, by1 = int(y + h * 0.04), int(y + h * 0.50)
        reg = crudo[max(0, by0):max(by0 + 1, by1), max(0, bx0):max(bx0 + 1, bx1)]
        if reg.size == 0:
            return None
        reg = cv2.resize(reg, (24, 12)).astype(np.float32)
        # Se normaliza: un cambio de luz global no debe contar como habla.
        return (reg - reg.mean()) / (reg.std() + 1e-6)

    def actividad(p):
        ult = p["act"][-VENTANA:]
        if len(ult) < 3:
            return 0.0
        # Desviacion de los cambios, no el cambio medio: un unico salto por
        # reencuadre del detector no basta para parecer que habla.
        return float(np.mean(ult) * (1.0 + np.std(ult)))

    for idx, f in enumerate(archivos):
        img = cv2.imread(f)
        if img is None:
            salida.append(None)
            continue
        alto, ancho = img.shape[:2]
        crudo = cv2.cvtColor(img, cv2.COLOR_BGR2GRAY)
        gris = cv2.equalizeHist(crudo)
        detectadas = caras(gris, crudo)

        usadas = set()
        for (x, y, w, h) in detectadas:
            cx, cy = x + w / 2, y + h / 2
            mejor, mejor_d = None, 1e9
            for i, p in enumerate(pistas):
                if i in usadas:
                    continue
                d = ((cx - p["cx"]) ** 2 + (cy - p["cy"]) ** 2) ** 0.5
                if d < max(w, p["w"]) * 0.9 and d < mejor_d:
                    mejor, mejor_d = i, d

            if mejor is None:
                p = {"cx": cx, "cy": cy, "w": w, "h": h,
                     "sx": cx, "sy": cy, "sw": w, "sh": h,
                     "visto": idx, "boca": None, "act": []}
                pistas.append(p)
                usadas.add(len(pistas) - 1)
            else:
                p = pistas[mejor]
                p.update({"cx": cx, "cy": cy, "w": w, "h": h, "visto": idx})
                # Suavizado exponencial de la caja: mata el temblor del detector.
                a = 0.35
                p["sx"] += (cx - p["sx"]) * a
                p["sy"] += (cy - p["sy"]) * a
                p["sw"] += (w - p["sw"]) * a
                p["sh"] += (h - p["sh"]) * a
                usadas.add(mejor)

            nueva = parche(crudo, p)
            if nueva is not None:
                if p["boca"] is not None and p["boca"].shape == nueva.shape:
                    p["act"].append(float(np.mean(np.abs(nueva - p["boca"]))))
                p["boca"] = nueva

        vivas = [(i, p) for i, p in enumerate(pistas) if p["visto"] == idx]
        if not vivas:
            salida.append(None)
            continue
        if len(vivas) == 1:
            p = vivas[0][1]
            salida.append({"x": p["sx"] / ancho, "y": p["sy"] / alto,
                           "hf": p["sh"] / alto, "n": 1, "conf": 0.9})
            continue

        # Candado de audio: si en este cuadro no hay sonido de verdad (por
        # debajo del umbral adaptado a ESTE tramo), nadie puede ganar el turno
        # de "el que habla" sin importar cuanto se le mueva la boca — es
        # parpadeo, giro de cabeza o ruido del detector, no habla. Si no se
        # pudo calcular un umbral confiable, el candado no bloquea nada.
        hay_sonido = (UMBRAL_AUDIO is None or energias is None
                      or idx >= len(energias) or energias[idx] >= UMBRAL_AUDIO)

        orden = sorted(vivas, key=lambda ip: -actividad(ip[1]))
        lider_i, lider = orden[0]
        segundo = actividad(orden[1][1])
        activo = actividad(lider)

        gana = hay_sonido and activo > max(segundo * VENTAJA, 0.02)
        if gana and lider_i == ultimo_hablante:
            racha = RACHA_MIN
        elif gana:
            racha += 1
        else:
            racha = max(0, racha - 1)

        if racha >= RACHA_MIN:
            ultimo_hablante = lider_i
            salida.append({"x": lider["sx"] / ancho, "y": lider["sy"] / alto,
                           "hf": lider["sh"] / alto, "n": len(vivas), "conf": 0.85})
        elif ultimo_hablante is not None and any(i == ultimo_hablante for i, _ in vivas):
            # Nadie destaca ahora: se mantiene a quien hablaba, no se salta al medio.
            p = dict(vivas)[ultimo_hablante]
            salida.append({"x": p["sx"] / ancho, "y": p["sy"] / alto,
                           "hf": p["sh"] / alto, "n": len(vivas), "conf": 0.6})
        else:
            # Aun no se sabe quien habla: se encuadra a todos.
            cx = sum(p["sx"] for _, p in vivas) / len(vivas)
            cy = sum(p["sy"] for _, p in vivas) / len(vivas)
            chf = sum(p["sh"] for _, p in vivas) / len(vivas) / alto
            salida.append({"x": cx / ancho, "y": cy / alto, "hf": chf,
                           "n": len(vivas), "conf": 0.45})

    # Que fraccion del alto ocupa la cara, tipicamente: la mediana pesa mas
    # que el promedio porque un par de cuadros con deteccion rara (muy chica
    # o muy grande) no debe mover la decision de zoom para todo el clip.
    fracciones = [p["hf"] for p in salida if p and p.get("hf", 0) > 0]
    cara_frac = float(np.median(fracciones)) if fracciones else 0.0

    print(json.dumps({"ancho": ancho, "alto": alto, "fps": float(sys.argv[2]),
                      "detectados": sum(1 for p in salida if p), "total": len(salida),
                      "cascadas": len(CARAS), "caraFrac": cara_frac, "puntos": salida}))
except Exception:
    morir("fallo-inesperado", traceback.format_exc())
`;

let _soporte = null;

// Comprueba una sola vez si el servidor puede hacer seguimiento.
export async function soportaSeguimiento() {
  if (_soporte !== null) return _soporte;
  const py = await findPython();
  if (!py) { _soporte = false; return _soporte; }
  try {
    await run(py, ['-c', 'import cv2, numpy']);
    // Basta con que existan los clasificadores en ALGUNA de las dos carpetas.
    const propia = fs.existsSync(path.join(CASCADAS_PROPIAS, 'haarcascade_frontalface_default.xml'));
    if (propia) { _soporte = true; return _soporte; }
    await run(py, ['-c',
      'import cv2, os, sys; d = cv2.data.haarcascades; ' +
      'sys.exit(0 if os.path.exists(os.path.join(d, "haarcascade_frontalface_default.xml")) else 1)']);
    _soporte = true;
  } catch { _soporte = false; }
  return _soporte;
}

export function _reiniciarSoporte() { _soporte = null; }

// Saca cuadros pequeños del tramo del clip para analizarlos. Si se pasa
// `region` ({x, width}), primero se recorta esa franja horizontal del cuadro
// ANTES de sacar los fotogramas: así el análisis (y por lo tanto el "a quién
// sigo") solo mira esa franja. Lo usa el modo "pantalla dividida" para
// analizar cada mitad por separado, como si fuera un video aparte.
async function extraerCuadros(src, inicio, duracion, carpeta, region) {
  fs.mkdirSync(carpeta, { recursive: true });
  const recortePrevio = region ? `crop=${region.width}:ih:${region.x}:0,` : '';
  await run('ffmpeg', [
    '-y', '-ss', inicio.toFixed(2), '-i', src, '-t', duracion.toFixed(2),
    '-vf', `${recortePrevio}fps=${FPS_ANALISIS},scale=${ANCHO_ANALISIS}:-2`,
    '-q:v', '6', path.join(carpeta, '%04d.jpg')
  ]);
  return fs.readdirSync(carpeta).filter(f => f.endsWith('.jpg')).length;
}

// Dado el espacio disponible (ancho x alto) y el aspecto de salida deseado,
// devuelve el recorte mas grande de ese aspecto que cabe en el espacio
// disponible: usa el alto completo si el ancho que eso pide entra, si no
// usa el ancho completo y achica el alto. Es el mismo calculo que antes vivia
// fijo con "meta.height * 9/16", solo que ahora sirve para CUALQUIER
// combinacion de espacio disponible y aspecto de salida (el cuadro completo
// en el modo normal, o una mitad angosta en el modo "pantalla dividida").
function calcularRecorte(anchoDisponible, altoDisponible, salidaW, salidaH) {
  const anchoSiUsaAltoCompleto = Math.round(altoDisponible * salidaW / salidaH);
  if (anchoSiUsaAltoCompleto <= anchoDisponible) {
    return { ancho: anchoSiUsaAltoCompleto, alto: altoDisponible };
  }
  const altoSiUsaAnchoCompleto = Math.round(anchoDisponible * salidaH / salidaW);
  return { ancho: anchoDisponible, alto: altoSiUsaAnchoCompleto };
}

// Rellena los huecos (cuadros sin cara) con el ultimo valor conocido, para que
// el encuadre no salte al centro cada vez que alguien gira la cabeza.
function rellenar(puntos) {
  const salida = puntos.slice();
  let ultimo = null;
  for (let i = 0; i < salida.length; i++) {
    if (salida[i]) ultimo = salida[i];
    else if (ultimo) salida[i] = { ...ultimo, conf: ultimo.conf * 0.7 };
  }
  let siguiente = null;
  for (let i = salida.length - 1; i >= 0; i--) {
    if (salida[i]) siguiente = salida[i];
    else if (siguiente) salida[i] = { ...siguiente, conf: siguiente.conf * 0.7 };
  }
  return salida;
}

// Convierte la lista de centros detectados en el recorrido real de la camara.
// Aqui vive el "suave y estable": la camara solo se mueve si el objetivo se
// sale de la zona segura, y cuando lo hace se acerca poco a poco.
export function trayectoria(puntos, { anchoOrigen, anchoRecorte, fps = FPS_ANALISIS, campo = 'x', sesgo = 0.5 }) {
  const maxX = Math.max(0, anchoOrigen - anchoRecorte);
  const centroPorDefecto = maxX / 2;
  const margen = anchoRecorte * ZONA_SEGURA;
  const reposo = anchoRecorte * ZONA_REPOSO;
  const pasoMax = (anchoRecorte * VELOCIDAD_MAX) / fps;   // pixeles por muestra
  let x = null;
  let moviendo = false;
  let objetivoPrevio = null;
  let velocidad = 0;          // pixeles por muestra, suavizada
  const claves = [];

  puntos.forEach((p, i) => {
    const t = i / fps;
    const objetivo = p
      ? Math.min(maxX, Math.max(0, p[campo] * anchoOrigen - anchoRecorte * sesgo))
      : centroPorDefecto;
    if (x === null) x = objetivo;

    // Velocidad de la persona, suavizada para que un salto del detector no la
    // dispare. Es lo que permite anticiparse en vez de ir siempre detras.
    if (objetivoPrevio !== null) {
      velocidad += ((objetivo - objetivoPrevio) - velocidad) * 0.4;
    }
    objetivoPrevio = objetivo;

    const dif = objetivo - x;
    // Arranca la persecucion si la cara se salio de la zona segura; solo se
    // detiene cuando vuelve casi al centro. Asi no se queda a medio camino.
    if (!moviendo && Math.abs(dif) > margen) moviendo = true;
    else if (moviendo && Math.abs(dif) < reposo) moviendo = false;

    // Fuera de la zona -> persecucion. Dentro -> deriva lenta, que mantiene el
    // encuadre pegado a la persona sin que se note el movimiento.
    const base = moviendo ? SUAVIDAD : DERIVA;
    const energia = base * (p ? Math.max(0.4, p.conf) : 0.25);
    // Correccion del error + anticipacion del movimiento.
    const bruto = dif * energia + velocidad * ANTICIPACION;
    const paso = Math.max(-pasoMax, Math.min(pasoMax, bruto));
    x = Math.min(maxX, Math.max(0, x + paso));

    claves.push({ t, x: Math.round(x) });
  });

  // Se quitan las claves que no aportan: tramos donde la camara se mueve en
  // linea recta. Con la deriva continua quedan muchas mas que antes, asi que
  // si el resultado sigue siendo enorme se afloja la tolerancia: una expresion
  // de ffmpeg con cientos de tramos se evalua en CADA fotograma y cuesta caro.
  const podar = tolerancia => {
    const fuera = [];
    for (let i = 0; i < claves.length; i++) {
      const a = fuera[fuera.length - 1];
      const b = claves[i];
      const c = claves[i + 1];
      if (!a || !c) { fuera.push(b); continue; }
      const esperado = a.x + (c.x - a.x) * ((b.t - a.t) / Math.max(c.t - a.t, 1e-6));
      if (Math.abs(esperado - b.x) > tolerancia) fuera.push(b);
    }
    return fuera;
  };
  let podadas = podar(TOLERANCIA_CLAVE);
  for (let tol = TOLERANCIA_CLAVE * 2; podadas.length > 90 && tol <= 40; tol *= 2) {
    podadas = podar(tol);
  }
  return podadas.length ? podadas : [{ t: 0, x: Math.round(centroPorDefecto) }];
}

// Traduce las claves a una expresion de ffmpeg que interpola linealmente.
export function expresionCrop(claves) {
  if (claves.length === 1) return String(claves[0].x);
  let expr = String(claves[claves.length - 1].x);
  for (let i = claves.length - 2; i >= 0; i--) {
    const a = claves[i], b = claves[i + 1];
    const dt = Math.max(b.t - a.t, 1e-6);
    const tramo = `(${a.x}+(${b.x - a.x})*(t-${a.t.toFixed(3)})/${dt.toFixed(3)})`;
    expr = `if(lt(t,${b.t.toFixed(3)}),${tramo},${expr})`;
  }
  return expr;
}

// ---------------------------------------------------------------------------
// Corazon compartido: analiza un tramo (el cuadro completo, o solo una franja
// horizontal de el si se pasa `region`) y devuelve el filtro de ffmpeg que
// sigue a la cara dentro de ese espacio. Tanto filtroSeguimiento() (modo
// normal, cuadro completo) como filtroSeguimientoMitad() (una mitad del modo
// "pantalla dividida") son casos particulares de esta misma funcion.
// ---------------------------------------------------------------------------
async function _calcularSeguimiento({ src, clip, jobId, meta, region, salida, etiqueta }) {
  const anchoDisponible = region ? region.width : meta.width;
  const altoDisponible = meta.height;
  const carpeta = path.join(TMP_DIR, `${jobId}-seg-${etiqueta}`);
  try {
    const duracion = Math.max(1, clip.end - clip.start);
    const n = await extraerCuadros(src, clip.start, duracion, carpeta, region);
    if (!n) return { motivo: 'ffmpeg no pudo sacar cuadros del tramo' };

    // Candado de audio: se saca APARTE del video, con su propia llamada a
    // ffmpeg. Si falla (video sin audio, formato raro), no se revienta el
    // seguimiento: simplemente no se escribe audio.json y Python sigue solo
    // con el movimiento de boca, igual que antes de este cambio.
    try {
      const pcm = await pcmDelTramo(src, clip.start, duracion);
      const energias = energiaPorCuadro(pcm, FPS_ANALISIS, n);
      fs.writeFileSync(path.join(carpeta, 'audio.json'), JSON.stringify(energias));
    } catch { /* sin candado de audio para este clip; se sigue solo con video */ }

    const py = await findPython();
    const scriptPath = path.join(TMP_DIR, 'rastreo.py');
    fs.writeFileSync(scriptPath, RASTREO_PY);
    const { out } = await run(py, [scriptPath, carpeta, String(FPS_ANALISIS), CASCADAS_PROPIAS]);
    const data = JSON.parse(out.trim().split('\n').pop());
    if (data.error) {
      // El detalle completo se guarda aparte: en la consola no cabe y es
      // justo lo que hace falta para saber que pasa de verdad.
      const informe = path.join(TMP_DIR, 'seguimiento-error.txt');
      try {
        fs.writeFileSync(informe, `${data.error}\n\n${data.detalle || '(sin detalle)'}\n`);
      } catch { /* da igual */ }
      return {
        motivo: `${data.error}${data.detalle ? ' — ' + String(data.detalle).split('\n').filter(Boolean).pop() : ''}`,
        informe
      };
    }
    if (!Array.isArray(data.puntos)) return { motivo: 'el analisis no devolvio datos' };

    const detectados = data.puntos.filter(Boolean).length;
    // Si apenas se vio una cara en el 12% de los cuadros, no hay a quien seguir.
    if (detectados < data.puntos.length * 0.12) {
      return { motivo: `solo se vio una cara en ${detectados} de ${data.puntos.length} cuadros analizados` };
    }

    // Recorte base (sin zoom): el mas grande del aspecto de salida que cabe
    // en el espacio disponible (el cuadro completo, o la mitad, segun quien
    // llame). Esto reemplaza el "meta.height * 9/16" que antes estaba fijo.
    const base = calcularRecorte(anchoDisponible, altoDisponible, salida.w, salida.h);

    // Smart Auto-Crop: si la cara tipica ocupa menos de OBJETIVO_CARA del
    // alto final, se achica el recuadro base (ancho Y alto, para mantener el
    // aspecto de salida) para acercarse a esa fraccion, sin pasar de
    // ZOOM_MIN. Pero si la cara medida es DEMASIADO chica (por debajo de
    // CARA_MIN_CONFIABLE), no se confia en el dato: puede ser una deteccion
    // falsa o ruido del detector, no una persona de verdad muy lejos de
    // camara. En ese caso se cae al recorte base, exactamente como si no
    // hubiera zoom.
    const confiable = data.caraFrac >= CARA_MIN_CONFIABLE;
    const factor = (confiable && data.caraFrac < OBJETIVO_CARA)
      ? Math.max(ZOOM_MIN, data.caraFrac / OBJETIVO_CARA)
      : 1;
    const conZoom = factor < 1;
    const anchoRecorte = conZoom ? Math.max(1, Math.round(base.ancho * factor)) : base.ancho;
    const altoRecorte = conZoom ? Math.max(1, Math.round(base.alto * factor)) : base.alto;

    const puntos = rellenar(data.puntos);
    const clavesXcrudas = trayectoria(puntos, {
      anchoOrigen: anchoDisponible, anchoRecorte, fps: data.fps || FPS_ANALISIS,
      campo: 'x', sesgo: 0.5
    });
    // Si solo se analizo una franja (una mitad del modo dividido), la X sale
    // relativa a esa franja: se corre por region.x para que el recorte final
    // siga apuntando al lugar correcto dentro del cuadro COMPLETO (el filtro
    // de ffmpeg recorta sobre una copia entera del cuadro, no sobre la franja
    // ya recortada — ver el split=2 en pipeline.js).
    const offsetX = region ? region.x : 0;
    const clavesX = offsetX ? clavesXcrudas.map(c => ({ t: c.t, x: c.x + offsetX })) : clavesXcrudas;

    // Sin zoom Y el recorte usa el alto completo (modo normal): no hace
    // falta mover el eje vertical (equivale al recorte de siempre, ':0').
    // Con zoom, la camara tambien sigue el eje vertical de la cara. Sin
    // zoom pero con el alto recortado (una mitad angosta que igual necesito
    // recortar en altura para llegar al aspecto de salida), se centra fijo
    // en vez de pegarlo arriba.
    const clavesY = conZoom
      ? trayectoria(puntos, {
          anchoOrigen: altoDisponible, anchoRecorte: altoRecorte, fps: data.fps || FPS_ANALISIS,
          campo: 'y', sesgo: salida.sesgoY ?? 0.5
        })
      : [{ t: 0, x: Math.round((altoDisponible - altoRecorte) / 2) }];

    return {
      filtro: `crop=${anchoRecorte}:${altoRecorte}:'${expresionCrop(clavesX)}':'${expresionCrop(clavesY)}',scale=${salida.w}:${salida.h}:flags=bicubic,setsar=1`,
      claves: clavesX.length + clavesY.length,
      zoom: Math.round((altoRecorte / altoDisponible) * 100) / 100,
      cobertura: detectados / data.puntos.length
    };
  } catch (e) {
    try { fs.writeFileSync(path.join(TMP_DIR, 'seguimiento-error.txt'), String(e.message)); } catch {}
    return { motivo: `error al analizar: ${String(e.message).slice(0, 400)}` };
  } finally {
    try { fs.rmSync(carpeta, { recursive: true, force: true }); } catch { /* da igual */ }
  }
}

// ---------------------------------------------------------------------------
// Punto de entrada del modo normal: devuelve la cadena de filtro lista para
// ffmpeg, o {motivo} si no se pudo hacer seguimiento (el que llama cae a
// recorte centrado).
// ---------------------------------------------------------------------------
export async function filtroSeguimiento({ src, clip, jobId, index, meta }) {
  // Cada salida devuelve `motivo` para que el registro diga QUE fallo en vez
  // de adivinar entre tres causas posibles.
  if (!await soportaSeguimiento()) {
    return { motivo: 'falta opencv-python en el servidor (pip install opencv-python)' };
  }
  if (!meta?.width || !meta?.height) {
    return { motivo: 'no se pudo leer el tamaño del video de origen' };
  }

  const anchoRecorte = Math.round(meta.height * 9 / 16);
  // El video ya es vertical o mas estrecho: no hay nada que recorrer.
  if (anchoRecorte >= meta.width) {
    return { motivo: `el video ya es vertical (${meta.width}x${meta.height}), no hay nada que recorrer` };
  }

  return _calcularSeguimiento({
    src, clip, jobId, meta, region: null,
    salida: { w: 1080, h: 1920, sesgoY: 0.38 },
    etiqueta: String(index)
  });
}

// ---------------------------------------------------------------------------
// Punto de entrada del modo "pantalla dividida": igual que filtroSeguimiento,
// pero analiza y sigue la cara SOLO dentro de una mitad horizontal del
// cuadro. Cada mitad normalmente tiene a una sola persona (por eso funciona
// bien cuando el video de origen ya trae a las dos personas una al lado de
// la otra en la misma toma), asi que el mismo Python que sigue a "quien
// habla" en el modo normal aqui simplemente sigue a esa persona dentro de su
// mitad — sin que se note que es la misma pieza reutilizada. Si no hay
// soporte de seguimiento, o esa mitad no tiene una cara confiable, devuelve
// {motivo} y quien llama cae al recorte estatico de esa mitad, igual que
// siempre.
// ---------------------------------------------------------------------------
export async function filtroSeguimientoMitad({ src, clip, jobId, index, meta, mitad, salida }) {
  if (!await soportaSeguimiento()) {
    return { motivo: 'falta opencv-python en el servidor (pip install opencv-python)' };
  }
  if (!meta?.width || !meta?.height) {
    return { motivo: 'no se pudo leer el tamaño del video de origen' };
  }
  // "iw/2" en ffmpeg trunca: se replica aqui para que el recorte de analisis
  // caiga exactamente en la misma franja que luego recorta pipeline.js.
  const anchoMitad = Math.floor(meta.width / 2);
  const region = mitad === 'der' ? { x: anchoMitad, width: anchoMitad } : { x: 0, width: anchoMitad };

  return _calcularSeguimiento({
    src, clip, jobId, meta, region,
    salida: { w: salida?.w || 1080, h: salida?.h || 960, sesgoY: 0.42 },
    etiqueta: `${mitad}-${index}`
  });
}
