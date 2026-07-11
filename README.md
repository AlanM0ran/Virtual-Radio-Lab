# RLC·AM — Sintonizador de Radio AM (laboratorio virtual)

Puerto a HTML/CSS/JS estático de `Virtual_Radio_Lab.py` (Streamlit), pensado para desplegar en Vercel igual que ImpedanZ. Sin frameworks ni build step: `index.html` + `style.css` + `dsp.js` + `app.js`.

## Correr localmente
Cualquier servidor estático sirve (no abrir index.html con `file://` directo, porque el fetch de las fuentes/KaTeX y algunos detalles de canvas quieren un origen http). Por ejemplo:
```
npx serve .
# o
python3 -m http.server 8000
```

## Deploy
Igual que ImpedanZ: apuntar Vercel a la carpeta (framework preset "Other" / estático), no hace falta `vercel.json`.

## Decisiones de diseño (por qué no es un port 1:1)

**El original no es muestreable a fs=44100 Hz.** Las frecuencias de emisora (500-2000 "kHz" → 500.000-2.000.000 Hz reales) superan por mucho el límite de Nyquist (22.050 Hz), así que lo que se escuchaba no era la portadora real sino su alias. Acá la banda AM se reescala completa a 2-16 kHz (audible, bien adentro de Nyquist), conservando las mismas fórmulas de impedancia/resonancia/modulación — cambia la escala, no la física. Está explicado en el panel "Fundamento físico" de la página.

**La frecuencia de recepción ahora sí hace algo.** En el original, `fc_recep` se calculaba pero nunca se usaba en `filtro_rlc_banda` (el filtro dependía solo de R/L/C fijos). Acá el control de frecuencia de recepción resuelve C a partir de L y la frecuencia pedida (`C = 1/((2πf)²L)`), como el capacitor variable de una radio real. Hay un modo avanzado para fijar C a mano si querés explorar el espacio R/L/C libremente.

**Se limita el ancho de banda del audio antes de modular** (slider, default 3 kHz) — evita que las bandas laterales aliasen contra Nyquist, y de paso es fiel a que el AM real también transmite con ancho de banda reducido.

**Carga de audio vía Web Audio API** (`decodeAudioData`), no scipy/pydub — decodifica WAV y MP3 nativamente en el navegador, sin dependencias externas. También corrige un bug del original: la función `cargar_audio` estaba definida dos veces y la versión que realmente corría no remuestreaba los WAV a `fs` si venían grabados a otra frecuencia.

**El botón de descarga baja el mismo WAV codificado que se reproduce en el `<audio>`**, no bytes crudos con extensión `.wav` pegada (así bajaba el original — el archivo no era un WAV válido).

**Tope de 30s por audio** (antes 180s) para que la FFT + filtrado no cuelguen el hilo principal del navegador. Es una constante (`MAX_DURACION_SEG` en `app.js`), fácil de subir si hace falta.

## Verificación

`dsp.js` (FFT radix-2, filtro RLC, demodulación, etc.) se probó por separado con Node antes de integrarlo: FFT vs DFT ingenua (error ~1e-14), resonancia, y un caso de dos "emisoras" con tonos distintos — sintonizado a la primera, la correlación con su tono es 0.97 y con el de la otra 0.15; desintonizado, cae a 0.11. El flujo completo de la UI (wiring de controles, generación de canales, pipeline de procesamiento con audio sintético, salida) se corrió end-to-end con jsdom sirviendo los archivos reales por HTTP. Ninguno de los dos scripts de test se incluye acá porque no son parte de la app.

## Puntos fáciles de tocar
- Paleta y tipografías: variables al principio de `style.css`.
- Rango de frecuencias (2-16 kHz), defaults de estaciones, rangos de L/R/C: constantes al principio de `app.js`.
- Nombre del proyecto: "RLC·AM" aparece en `<title>`, el nameplate del header y el README — es solo texto, cambiarlo es trivial si preferís otro nombre para la suite.
