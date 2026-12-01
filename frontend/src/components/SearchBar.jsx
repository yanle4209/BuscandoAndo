import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { claveCabecera } from '../municipios';
import { borrarRecientes, normalizar, recientes } from '../busquedas';
import api from '../api/axios';
import './SearchBar.css';

/**
 * Barra de busqueda del Home, en una sola linea bajo la cabecera:
 * Municipio · Categoria · buscador · Mi ubicacion.
 *
 * El mapa ya no vive en el Home: solo aparece dentro de la ficha
 * completa. El punto de consulta se elige con el municipio o con el GPS.
 *
 * El buscador es ademas un combobox con desplegable propio:
 *
 * * con la caja vacia enseña las BUSQUEDAS RECIENTES del dispositivo
 *   (localStorage, ver ../busquedas.js — nada viaja al servidor);
 * * al teclear pide sugerencias al backend (con 250 ms de retardo)
 *   y las mezcla con las categorias que ya estan cargadas aqui, sin
 *   esperar a nadie para enseñar la primera;
 * * si la busqueda no casara con nada, la PRIMERA fila es la
 *   correccion («¿quisiste decir…?»), que es la unica forma de
 *   contarle al visitante que las erratas se perdonan.
 *
 * Las categorias se siguen recibiendo de Home y no se piden aqui: la
 * barra no hacia (ni hace) peticiones propias por eso.
 */
export default function SearchBar({
  filters,
  onSearch,
  onGeolocate,
  hasSearched,
  cabeceras,
  municipioClave,
  onMunicipio,
  // Las categorias las pide Home y llegan por aqui: la barra no hace
  // peticiones propias.
  categories = [],
  // Centro del circulo activo: sin punto no hay radio que aplicar en
  // las sugerencias (y la barra no las pide: R1.1).
  punto = null,
}) {
  const [text, setText] = useState(filters.text || '');
  // El desplegable se abre con el foco y se cierra al elegir, al
  // pulsar Escape o al hacer clic fuera del formulario.
  const [abierto, setAbierto] = useState(false);
  // Respuesta del backend de sugerencias. `cargando` va aparte para
  // poder decir «Buscando…» sin enseñar la lista vieja de antes.
  const [remoto, setRemoto] = useState({
    correccion: null, negocios: [], categorias: [], populares: [],
  });
  const [cargando, setCargando] = useState(false);
  // Fila marcada con el teclado (-1 = ninguna). Es el indice sobre
  // `filas`, que es como se pintan.
  const [activo, setActivo] = useState(-1);
  const [historial, setHistorial] = useState(() => recientes());

  const cajaRef = useRef(null);
  const inputRef = useRef(null);
  // El id del combobox, propio de ESTA instancia: si la barra se
  // montara dos veces (escritorio y movil), dos ids fijos duplicarian
  // el role="listbox" del lado del lector de pantalla.
  const idLista = useId();
  // Numeracion de peticiones: si llega una respuesta de una busqueda
  // que ya no es la ultima, se tira en vez de pisar la buena.
  const peticionRef = useRef(0);

  // El texto se borra desde fuera cuando R3.2 resetea la busqueda: sin
  // esto el input se quedaria con la busqueda que el sistema acaba de borrar.
  useEffect(() => {
    setText(filters.text || '');
  }, [filters.text]);

  useEffect(() => {
    if (text === '' && hasSearched) {
      onSearch({ text: '' });
    }
  }, [text]);

  // ---------------------------------------------------------------
  // Sugerencias del backend, con 250 ms de retardo por tecla.
  // ---------------------------------------------------------------
  const consulta = text.trim();
  useEffect(() => {
    if (!abierto || consulta.length < 2) {
      setRemoto({ correccion: null, negocios: [], categorias: [], populares: [] });
      setCargando(false);
      return undefined;
    }
    setCargando(true);
    const peticion = peticionRef.current + 1;
    peticionRef.current = peticion;
    const vigente = () => peticionRef.current === peticion;
    const reloj = setTimeout(() => {
      // El radio no viaja: si el backend no recibe lat/lng no aplica
      // ninguno, y con ellas usa SU radio (el mismo 5 km del listado).
      const params = { text: consulta };
      if (punto) {
        params.lat = punto.lat;
        params.lng = punto.lng;
      }
      api.get('/businesses/sugerencias/', { params })
        .then(({ data }) => {
          if (!vigente()) return;
          setRemoto({
            correccion: data.correccion || null,
            negocios: data.negocios || [],
            categorias: data.categorias || [],
            populares: data.populares || [],
          });
        })
        .catch(() => {
          if (!vigente()) return;
          // Sin backend (o sin red) el desplegable no se queda girando:
          // siguen estando las categorias de aqui y el historial.
          setRemoto({ correccion: null, negocios: [], categorias: [], populares: [] });
        })
        .finally(() => { if (vigente()) setCargando(false); });
    }, 250);
    return () => clearTimeout(reloj);
  }, [consulta, abierto, punto]);

  // Clic fuera del formulario -> cerrar. Se usa `mousedown` y no
  // `blur`: el blur saltaria ANTES del clic sobre una fila y el
  // desplegable desapareceria sin que se llegara a elegir nada.
  useEffect(() => {
    if (!abierto) return undefined;
    const fuera = (e) => {
      if (cajaRef.current && !cajaRef.current.contains(e.target)) {
        setAbierto(false);
      }
    };
    document.addEventListener('mousedown', fuera);
    return () => document.removeEventListener('mousedown', fuera);
  }, [abierto]);

  const handleSubmit = (e) => {
    e.preventDefault();
    setAbierto(false);
    setActivo(-1);
    onSearch({ text });
  };

  const handleCategoryChange = (e) => {
    onSearch({ category: e.target.value });
  };

  const borrar = () => {
    setText('');
    setActivo(-1);
    inputRef.current?.focus();
    // Si ya se habia buscado, vaciar la caja vuelve a la busqueda sin
    // texto (el efecto de arriba se encarga); si no, solo se limpia lo
    // tecleado.
  };

  // ---------------------------------------------------------------
  // El desplegable: sugerencias primero, historial despues.
  // ---------------------------------------------------------------
  const textoLargo = consulta.length >= 2;

  const filasSug = useMemo(() => {
    if (!textoLargo) return [];
    const salir = [];
    const vistos = new Set();
    const meter = (tipo, valor, extra) => {
      const clave = normalizar(valor);
      if (!clave || vistos.has(clave)) return;
      // Nunca sugerir lo MISMO que ya esta tecleado: «restarante» no
      // es un camino nuevo si ya esta en la caja. La categoria si puede
      // coincidir, porque elegirla no repite el texto: aplica el filtro.
      if (clave === normalizar(consulta) && tipo !== 'categoria') return;
      vistos.add(clave);
      salir.push({ tipo, valor, ...extra });
    };

    // La correccion por delante de todo: es la pregunta que explica
    // el resto de la lista.
    meter('correccion', remoto.correccion);

    remoto.negocios.forEach((n) => meter('negocio', n.texto));

    // Categorias de AQUI primero: ya estan cargadas y responden sin
    // esperar al backend (lo del servidor llega para las erratas, que
    // con las de casa no casarian).
    categories.forEach((cat) => {
      if (normalizar(cat.name).includes(consulta)) {
        meter('categoria', cat.name, { id: cat.id });
      }
    });
    remoto.categorias.forEach((cat) => meter('categoria', cat.texto, { id: cat.id }));

    remoto.populares.forEach((t) => meter('popular', t));

    return salir;
  }, [textoLargo, consulta, remoto, categories]);

  const filasRec = useMemo(() => {
    // Con la caja vacia manda el historial; con texto, se queda como
    // salida de repuesto solo si no hay NADA mas que enseñar.
    if (textoLargo && (filasSug.length > 0 || cargando)) return [];
    return historial
      .filter((t) => (textoLargo
        ? normalizar(t).includes(consulta) && normalizar(t) !== consulta
        : true))
      .slice(0, 6)
      .map((t) => ({ tipo: 'reciente', valor: t }));
  }, [textoLargo, filasSug.length, cargando, historial, consulta]);

  const filas = [...filasSug, ...filasRec];
  const verDropdown = abierto && (filas.length > 0 || (textoLargo && cargando));

  // La fila marcada cambia cuando la lista cambia: sin esto, la marca
  // podia quedar apuntando a otra fila (o a ninguna) tras refrescar.
  useEffect(() => { setActivo(-1); }, [consulta, abierto]);

  const elegir = (item) => {
    setAbierto(false);
    setActivo(-1);
    if (item.tipo === 'categoria') {
      // Elegir categoria aplica el filtro y deja el texto como esta:
      // borrar lo que alguien tecleo sin avisar seria sorprenderle.
      onSearch({ category: item.id });
      return;
    }
    setText(item.valor);
    onSearch({ text: item.valor });
  };

  const onKeyDown = (e) => {
    if (e.key === 'Escape') {
      setAbierto(false);
      setActivo(-1);
      return;
    }
    if (!verDropdown || filas.length === 0) return;
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setActivo((i) => (i + 1) % filas.length);
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setActivo((i) => (i <= 0 ? filas.length - 1 : i - 1));
    } else if (e.key === 'Enter' && activo >= 0 && filas[activo]) {
      e.preventDefault();
      elegir(filas[activo]);
    }
  };

  // Las cabeceras llegan planas del API y se agrupan aqui: la agrupacion
  // por provincia es cosa de la interfaz, no del backend.
  const porProvincia = useMemo(() => {
    const grupos = new Map();
    (cabeceras || []).forEach((c) => {
      if (!grupos.has(c.provincia)) grupos.set(c.provincia, []);
      grupos.get(c.provincia).push(c);
    });
    return Array.from(grupos.entries())
      .map(([provincia, lista]) => ({
        provincia,
        lista: lista.slice()
          .sort((a, b) => a.municipio.localeCompare(b.municipio, 'es')),
      }))
      .sort((a, b) => a.provincia.localeCompare(b.provincia, 'es'));
  }, [cabeceras]);

  const tituloFila = (item) => {
    if (item.tipo === 'correccion') {
      return (
        <>
          <span className="sug-texto sug-texto--correccion">{item.valor}</span>
          <span className="sug-nota">¿Quisiste decir?</span>
        </>
      );
    }
    if (item.tipo === 'reciente') {
      return (
        <>
          <svg className="sug-icono" viewBox="0 0 24 24" fill="none"
            stroke="currentColor" strokeWidth="2" aria-hidden="true">
            <circle cx="12" cy="12" r="9" />
            <path d="M12 7v5l3 2" />
          </svg>
          <span className="sug-texto">{item.valor}</span>
          <span className="sug-nota">Reciente</span>
        </>
      );
    }
    const etiqueta = {
      negocio: 'Negocio',
      categoria: 'Categoría',
      popular: 'También se busca',
    }[item.tipo];
    return (
      <>
        <svg className="sug-icono" viewBox="0 0 24 24" fill="none"
          stroke="currentColor" strokeWidth="2" aria-hidden="true">
          <circle cx="11" cy="11" r="8" />
          <path d="m21 21-4.35-4.35" />
        </svg>
        <span className="sug-texto">{item.valor}</span>
        <span className="sug-nota">{etiqueta}</span>
      </>
    );
  };

  const pintar = (item, i) => (
    <li key={`${item.tipo}-${item.valor}`}>
      <button
        type="button"
        id={`sug-fila-${i}`}
        className={`sug-fila ${activo === i ? 'sug-fila--activo' : ''}`}
        role="option"
        aria-selected={activo === i}
        // El marcado con el teclado tiene que verse sin mover el foco
        // del input: por eso la marca es una clase y no el foco real.
        onMouseEnter={() => setActivo(i)}
        onClick={() => elegir(item)}
      >
        {tituloFila(item)}
      </button>
    </li>
  );

  return (
    <div className="search-bar-container">
      {/* R1.1: sin GPS, elegir municipio es OBLIGATORIO. Por eso no vive
          detras de un boton "Filtros": quien niegue la ubicacion tiene que
          llegar al selector en un toque. */}
      <div className="filter-group municipio-group">
        <label>Municipio</label>
        {/* aria-label (y no label[for]): el select mantiene nombre
            accesible sin depender de ids. */}
        <select
          aria-label="Municipio"
          value={municipioClave}
          onChange={(e) => onMunicipio(e.target.value)}
        >
          <option value="">Elige tu municipio</option>
          {porProvincia.map((grupo) => (
            <optgroup key={grupo.provincia} label={grupo.provincia}>
              {grupo.lista.map((c) => (
                <option key={claveCabecera(c)} value={claveCabecera(c)}>
                  {c.municipio}
                </option>
              ))}
            </optgroup>
          ))}
        </select>
      </div>

      {/* Categoria siempre visible: forma parte del "menu" en linea. */}
      <div className="filter-group categoria-group">
        <label>Categoría</label>
        <select
          aria-label="Categoría"
          value={filters.category}
          onChange={handleCategoryChange}
        >
          <option value="">Todas</option>
          {categories.map((cat) => (
            <option key={cat.id} value={cat.id}>{cat.name}</option>
          ))}
        </select>
      </div>

      <form
        onSubmit={handleSubmit}
        className="search-form"
        ref={cajaRef}
        role="search"
      >
        <div className="search-input-wrapper">
          <svg className="search-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
            <circle cx="11" cy="11" r="8"/>
            <path d="m21 21-4.35-4.35"/>
          </svg>
          <input
            ref={inputRef}
            type="text"
            className="search-input"
            placeholder="Buscar negocio, categoría o dirección..."
            value={text}
            onChange={(e) => { setText(e.target.value); setActivo(-1); }}
            onFocus={() => {
              // El historial se relee AQUI y no en cada render: quien
              // busca en otra pestana (o en el modal) actualiza el
              // localStorage y este input no se entera hasta que vuelve
              // a enfocarse.
              setHistorial(recientes());
              setAbierto(true);
            }}
            onKeyDown={onKeyDown}
            // Combobox (WAI-ARIA): el input sigue mandando el Enter y
            // el desplegable se pinta debajo, pero el teclado y el lector
            // de pantalla se enteran de que hay opciones.
            role="combobox"
            aria-expanded={verDropdown}
            aria-controls={idLista}
            aria-autocomplete="list"
            aria-activedescendant={
              activo >= 0 && filas[activo]
                ? `sug-fila-${activo}`
                : undefined
            }
          />
          {/* Borrar lo escrito: visible solo con texto dentro, para no
              pintar un ✕ sobre el placeholder. */}
          {text && (
            <button
              type="button"
              className="search-clear"
              aria-label="Borrar lo escrito"
              onClick={borrar}
            >
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor"
                strokeWidth="2.4" aria-hidden="true">
                <path d="M18 6 6 18M6 6l12 12" />
              </svg>
            </button>
          )}
          <button type="submit" className="search-btn">Buscar</button>
        </div>

        {verDropdown && (
          <div
            className="sug"
            id={idLista}
            role="listbox"
            aria-label="Sugerencias de búsqueda"
          >
            {filasSug.length === 0 && cargando && (
              <p className="sug-linea">Buscando sugerencias…</p>
            )}

            {filasSug.length > 0 && (
              <ul className="sug-lista">
                {filasSug.map((item, i) => pintar(item, i))}
              </ul>
            )}

            {textoLargo && filasSug.length === 0 && !cargando && (
              <p className="sug-linea">
                Sin sugerencias todavía: pulsa «Buscar» y lo miramos con
                calma.
              </p>
            )}

            {filasRec.length > 0 && (
              <>
                <div className="sug-titulo">
                  <span>Tus búsquedas recientes</span>
                  <button
                    type="button"
                    className="sug-borrar"
                    onClick={() => setHistorial(borrarRecientes())}
                  >
                    Borrar
                  </button>
                </div>
                <ul className="sug-lista">
                  {filasRec.map((item, i) => pintar(item, filasSug.length + i))}
                </ul>
              </>
            )}
          </div>
        )}
      </form>

      <button type="button" className="geo-btn" onClick={onGeolocate}>
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" width="14" height="14">
          <circle cx="12" cy="12" r="3"/>
          <path d="M12 2v4M12 18v4M2 12h4M18 12h4"/>
        </svg>
        Mi ubicación
      </button>
    </div>
  );
}
