import streamlit as st
import numpy as np
import matplotlib.pyplot as plt
from scipy.io import wavfile
from scipy.signal import find_peaks
import base64
import io
import tempfile
import os
# ------------------------------------------------------------
# Parámetros de simulación
# ------------------------------------------------------------
fs = 44100  # frecuencia de muestreo (simulación a escala)
MAX_DURACION_SEG = 180  # segundos


def cargar_audio(contenido, nombre):
    """
    Carga un archivo WAV o MP3, lo limita a MAX_DURACION_SEG segundos,
    lo remuestrea a FS_TARGET Hz y normaliza.
    """
    try:
        if nombre.endswith('.wav'):
            with io.BytesIO(contenido) as f:
                fs_orig, data = wavfile.read(f)
                if data.ndim > 1:
                    data = data.mean(axis=1)
                data = data.astype(np.float32)
                data = data / (np.max(np.abs(data)) + 1e-6)

                # Si la duración es mayor a MAX_DURACION_SEG, recortar
                duracion_orig = len(data) / fs_orig
                if duracion_orig > MAX_DURACION_SEG:
                    st.warning(f"El audio original dura {duracion_orig:.1f}s. Se recortará a {MAX_DURACION_SEG}s.")
                    muestras_max = int(MAX_DURACION_SEG * fs_orig)
                    data = data[:muestras_max]
                    duracion_orig = MAX_DURACION_SEG

                # Remuestrear a FS_TARGET si es diferente
                if fs_orig != fs:
                    # Calcular nuevos índices mediante interpolación lineal
                    old_indices = np.linspace(0, len(data)-1, len(data))
                    new_indices = np.linspace(0, len(data)-1, int(duracion_orig * fs))
                    data = np.interp(new_indices, old_indices, data)
                    fs_audio = fs
                else:
                    fs_audio = fs_orig
                return data, fs_audio

        elif nombre.endswith('.mp3'):
            try:
                from pydub import AudioSegment
            except ImportError:
                st.error("Para cargar MP3 necesitas instalar pydub: pip install pydub")
                return None, None

            with tempfile.NamedTemporaryFile(delete=False, suffix='.mp3') as tmp:
                tmp.write(contenido)
                tmp_path = tmp.name
            try:
                audio = AudioSegment.from_mp3(tmp_path)
                # Recortar duración
                duracion_ms = len(audio)
                duracion_seg = duracion_ms / 1000.0
                if duracion_seg > MAX_DURACION_SEG:
                    st.warning(f"El audio '{nombre}' dura {duracion_seg:.1f}s. Se recortará a {MAX_DURACION_SEG}s.")
                    audio = audio[:MAX_DURACION_SEG * 1000]
                # Remuestrear a FS_TARGET
                if audio.frame_rate != fs:
                    audio = audio.set_frame_rate(fs)
                # Convertir a array numpy mono
                samples = np.array(audio.get_array_of_samples(), dtype=np.float32)
                if audio.channels > 1:
                    samples = samples.reshape(-1, audio.channels).mean(axis=1)
                # Normalizar
                samples = samples / (np.max(np.abs(samples)) + 1e-6)
                return samples, fs
            finally:
                os.unlink(tmp_path)
        else:
            st.error("Formato no soportado. Use WAV o MP3.")
            return None, None
    except Exception as e:
        st.error(f"Error al cargar audio {nombre}: {e}")
        return None, None

def cargar_audio(contenido, nombre):
    """Carga archivo WAV o MP3 y devuelve señal mono normalizada."""
    try:
        if nombre.endswith('.wav'):
            with io.BytesIO(contenido) as f:
                fs_audio, data = wavfile.read(f)
                if data.ndim > 1:
                    data = data.mean(axis=1)
                data = data.astype(np.float32)
                data = data / (np.max(np.abs(data)) + 1e-6)
                return data, fs_audio
        elif nombre.endswith('.mp3'):
            from pydub import AudioSegment
            with tempfile.NamedTemporaryFile(delete=False, suffix='.mp3') as tmp:
                tmp.write(contenido)
                tmp_path = tmp.name
            audio = AudioSegment.from_mp3(tmp_path)
            os.unlink(tmp_path)
            data = np.array(audio.get_array_of_samples(), dtype=np.float32)
            if audio.channels > 1:
                data = data.reshape(-1, audio.channels).mean(axis=1)
            data = data / (np.max(np.abs(data)) + 1e-6)
            return data, audio.frame_rate
        else:
            return None, None
    except Exception as e:
        st.error(f"Error al cargar audio: {e}")
        return None, None

def generar_audio_modulado(audio, fc, mod_index=0.8, duracion=None):
    """Genera señal AM con portadora fc (en Hz) a escala de tiempo."""
    if duracion is None:
        duracion = len(audio) / fs
    t = np.linspace(0, duracion, int(fs * duracion), endpoint=False)
    if len(audio) > len(t):
        audio = audio[:len(t)]
    else:
        audio = np.pad(audio, (0, len(t)-len(audio)), mode='constant')
    carrier = np.cos(2 * np.pi * fc * t)
    modulated = (1 + mod_index * audio) * carrier
    return t, modulated

def filtro_rlc_banda(frecuencias, R, L, C):
    """Respuesta en frecuencia de un circuito RLC serie (corriente)"""
    omega = 2 * np.pi * frecuencias
    Z = R + 1j * (omega * L - 1/(omega * C + 1e-12))
    H = 1 / (Z + 1e-12)   # transferencia (corriente)
    return H

def demodular_envolvente(senal):
    """Demodulación por envolvente con filtro paso bajo simple."""
    env = np.abs(senal)
    window = np.ones(50)/50
    env_filt = np.convolve(env, window, mode='same')
    return env_filt / (np.max(env_filt) + 1e-6)

# ------------------------------------------------------------
# Configuración de la página
# ------------------------------------------------------------
st.set_page_config(layout="wide", page_title="Sintonizador de Radio AM con Control Manual")
st.title("📻 Sintonizador de Radio AM - Entrada numérica directa")
st.markdown("Carga hasta 3 audios, asigna frecuencias de emisión y sintoniza la frecuencia de recepción escribiendo el valor.")

# Inicializar estado
if 'audios' not in st.session_state:
    st.session_state.audios = [None, None, None]
    st.session_state.fc_emisor = [880, 1050, 1200]   # kHz
    st.session_state.nombres = ["", "", ""]

# ------------------------------------------------------------
# Controles laterales
# ------------------------------------------------------------
col_left, col_right = st.columns([1, 2])

with col_left:
    st.subheader("🎵 Fuentes de audio")
    for i in range(3):
        with st.expander(f"Canal {i+1}"):
            uploaded = st.file_uploader(f"Audio {i+1} (WAV/MP3)", type=['wav','mp3'], key=f"upload_{i}")
            if uploaded is not None:
                audio_data, sr = cargar_audio(uploaded.read(), uploaded.name)
                if audio_data is not None:
                    st.session_state.audios[i] = audio_data
                    st.session_state.nombres[i] = uploaded.name
                    st.success(f"Cargado: {uploaded.name}")
            fc_khz = st.number_input(f"Frecuencia emisión (kHz)", min_value=500, max_value=2000, value=st.session_state.fc_emisor[i], step=10, key=f"fc_emisor_{i}")
            st.session_state.fc_emisor[i] = fc_khz
            if st.session_state.audios[i] is not None:
                with io.BytesIO() as buf:
                    wavfile.write(buf, fs, (st.session_state.audios[i] * 32767).astype(np.int16))
                    b64 = base64.b64encode(buf.getvalue()).decode('utf-8')
                st.markdown(f'<audio controls src="data:audio/wav;base64,{b64}" style="width:100%">', unsafe_allow_html=True)
    
    st.subheader("📡 Sintonizador (Circuito RLC)")
    # Entrada manual de frecuencia de recepción
    freq_sintonizador_khz = st.number_input("Frecuencia de recepción (kHz)", min_value=500, max_value=2000, value=880, step=1, format="%d")
    
    # Valores realistas para banda AM (L en µH, C en pF) con entrada manual
    L_uh = st.number_input("Inductancia L (µH)", min_value=10, max_value=1000, value=200, step=10)
    C_pf = st.number_input("Capacitancia C (pF)", min_value=10, max_value=1000, value=100, step=10)
    R = st.number_input("Resistencia R (Ω)", min_value=1, max_value=1000, value=50, step=5)
    
    L = L_uh * 1e-6   # Henry
    C = C_pf * 1e-12  # Faradios
    f_res_khz = (1/(2*np.pi*np.sqrt(L*C))) / 1000
    st.info(f"⚡ Frecuencia de resonancia del circuito: **{f_res_khz:.1f} kHz**")
    
    # Filtro paso bajo adicional para eliminar portadora residual
    corte_pb_khz = st.slider("Filtro paso bajo post-demodulación (kHz)", 1, 10, 5, help="Elimina tonos agudos (portadora residual)")
    corte_pb = corte_pb_khz * 1000  # Hz
    
    # Dibujo del circuito
    st.subheader("🔌 Circuito RLC Serie")
    fig_circ, ax = plt.subplots(figsize=(4, 2))
    ax.axis('off')
    ax.text(0.05, 0.5, 'Antena', fontsize=10)
    ax.plot([0.15, 0.25], [0.5, 0.5], 'k-')
    ax.add_patch(plt.Rectangle((0.25, 0.4), 0.1, 0.2, fill=None, edgecolor='k'))
    ax.text(0.28, 0.55, 'R', fontsize=10)
    ax.plot([0.35, 0.45], [0.5, 0.5], 'k-')
    ax.plot([0.45, 0.5, 0.55, 0.6, 0.65], [0.5, 0.6, 0.4, 0.6, 0.5], 'k-')
    ax.text(0.52, 0.63, 'L', fontsize=10)
    ax.plot([0.65, 0.75], [0.5, 0.5], 'k-')
    ax.plot([0.75, 0.8], [0.5, 0.5], 'k-')
    ax.plot([0.8, 0.8], [0.45, 0.55], 'k-')
    ax.plot([0.85, 0.85], [0.45, 0.55], 'k-')
    ax.plot([0.85, 0.95], [0.5, 0.5], 'k-')
    ax.text(0.82, 0.6, 'C', fontsize=10)
    ax.set_xlim(0,1)
    ax.set_ylim(0,1)
    st.pyplot(fig_circ)
    
    procesar = st.button("🎛️ Sintonizar y demodular", use_container_width=True)

# ------------------------------------------------------------
# Procesamiento y visualización
# ------------------------------------------------------------
if procesar:
    duraciones = []
    for i in range(3):
        if st.session_state.audios[i] is not None:
            duraciones.append(len(st.session_state.audios[i]) / fs)
    if not duraciones:
        st.warning("No hay ningún audio cargado.")
    else:
        duracion_max = max(duraciones)
        t = np.linspace(0, duracion_max, int(fs * duracion_max), endpoint=False)
        senal_total = np.zeros(len(t))
        
        # Mezclar las emisoras moduladas
        for i in range(3):
            if st.session_state.audios[i] is not None:
                audio = st.session_state.audios[i]
                fc = st.session_state.fc_emisor[i] * 1000  # Hz
                _, mod = generar_audio_modulado(audio, fc, mod_index=0.8, duracion=duracion_max)
                senal_total += mod
        
        # Aplicar filtro RLC sintonizado
        freqs = np.fft.fftfreq(len(t), 1/fs)
        X = np.fft.fft(senal_total)
        fc_recep = freq_sintonizador_khz * 1000
        H = filtro_rlc_banda(freqs, R, L, C)
        Y = H * X
        senal_filtrada = np.real(np.fft.ifft(Y))
        
        # Demodular envolvente
        demodulada = demodular_envolvente(senal_filtrada)
        
        # Filtro paso bajo adicional para eliminar portadora residual
        if corte_pb > 0:
            # Media móvil con longitud ~ fs / corte_pb
            filtro_len = max(3, int(fs / corte_pb))
            window = np.ones(filtro_len) / filtro_len
            demodulada = np.convolve(demodulada, window, mode='same')
        
        # Normalizar
        max_val = np.max(np.abs(demodulada))
        if max_val > 0:
            demodulada = demodulada / max_val
        
        # Mostrar gráficas con Plotly (mismo que antes)
        import plotly.graph_objects as go
        from plotly.subplots import make_subplots
        
        muestras = min(len(t), int(0.02*fs))
        fig1 = make_subplots(rows=3, cols=1, shared_xaxes=True,
                            subplot_titles=("Señal AM total (modulada)", "Señal filtrada por RLC", "Audio demodulado"))
        fig1.add_trace(go.Scatter(x=t[:muestras], y=senal_total[:muestras], line=dict(color='blue')), row=1, col=1)
        fig1.add_trace(go.Scatter(x=t[:muestras], y=senal_filtrada[:muestras], line=dict(color='orange')), row=2, col=1)
        fig1.add_trace(go.Scatter(x=t[:muestras], y=demodulada[:muestras], line=dict(color='green')), row=3, col=1)
        fig1.update_layout(height=550, title_text="Señales en el tiempo (primeros 20 ms)")
        col_right.plotly_chart(fig1, use_container_width=True)
        
        # Espectros
        N = len(t)
        espectro_mod = np.abs(np.fft.fft(senal_total))[:N//2]
        freqs_plot = np.fft.fftfreq(N, 1/fs)[:N//2] / 1000
        fig2 = make_subplots(rows=2, cols=1, subplot_titles=("Espectro de la señal modulada", "Respuesta en frecuencia del filtro RLC"))
        fig2.add_trace(go.Scatter(x=freqs_plot, y=20*np.log10(espectro_mod+1e-6), line=dict(color='blue')), row=1, col=1)
        H_mag = np.abs(H)[:N//2]
        fig2.add_trace(go.Scatter(x=freqs_plot, y=20*np.log10(H_mag+1e-6), line=dict(color='red')), row=2, col=1)
        fig2.update_xaxes(title_text="Frecuencia (kHz)", row=2, col=1)
        fig2.update_yaxes(title_text="dB")
        fig2.update_layout(height=500)
        col_right.plotly_chart(fig2, use_container_width=True)
        
        # Audio resultado
        col_right.subheader("🎧 Audio sintonizado")
        with io.BytesIO() as buf:
            wavfile.write(buf, fs, (demodulada * 32767).astype(np.int16))
            b64 = base64.b64encode(buf.getvalue()).decode('utf-8')
        col_right.markdown(f'<audio controls src="data:audio/wav;base64,{b64}" style="width:100%">', unsafe_allow_html=True)
        col_right.download_button("⬇️ Descargar audio demodulado", data=demodulada.tobytes(), file_name="radio_sintonizada.wav", mime="audio/wav")
        
        st.success("✅ Sintonización completada")