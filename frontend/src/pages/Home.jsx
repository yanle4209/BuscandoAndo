import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from 'react';
import SearchBar from '../components/SearchBar';
import BusinessCard from '../components/BusinessCard';
import AnuncioCard from '../components/AnuncioCard';
import AnuncioVideoCard from '../components/AnuncioVideoCard';
import CorrectionModal from '../components/CorrectionModal';
import HeroCollage from '../components/HeroCollage';
import MapOverlay from '../components/MapOverlay';
import { claveCabecera } from '../municipios';
import { guardarReciente, normalizar, recientes } from '../busquedas';
import { useNavigate, useSearchParams } from 'react-router-dom';
import api from '../api/axios';
import './Home.css';

// R1.3: el radio es fijo a 5 km en las dos plataformas. El backend ya lo
// acota por arriba, pero se manda explicito porque la portada tambien
// filtra por distancia y no debe depender de un default.
const RADIO_KM = 5;

// El backend tiene page_size por parámetro (SearchPagination, sin
// tope), así que el frontend manda page_size explícito (ver fetchBusinesses)
// y este número es la ventana exacta de cada página:
// 5 columnas × 3 filas = 15. Antes valía 12 y con una celda destacado/
// video/anuncio (2×2, 4 huecos) las 12 tarjetas no llenaban las filas y
// quedaba UNA sola tarjeta suelta en la última fila. Con 15, las filas
// salen completas siempre y, si hay celda, queda una fila con 4
// (intencionada, no suelta).
const POR_PAGINA = 15;
// R1.a disparo 3: refrescar cuando el usuario se aleja >= 500 m del ultimo
// punto consultado.
const UMBRAL_MOV_KM = 0.5;
// R1.a: minimo 30 s entre refrescos AUTOMATICOS por movimiento. Los cambios
// explicitos de punto (llegada, municipio, primera busqueda, "Mi ubicacion")
// no se limitan: si no, el refresco de llegada se descartaria y te quedarias
// viendo resultados de destino con el GPS ya dentro del circulo.
const THROTTLE_MS = 30000;
// R3.4: la ciudad elegida se recuerda entre sesiones, pero solo como base
// para cuando no hay GPS (R3.6). El destino no se reanuda.
const CLAVE_MUNICIPIO = 'buscandoando.municipio';
// FASE1: a mas de 30 km de cualquier cabecera de fase no hay fichas
// cerca — el MISMO criterio que geografia.punto_en_fase del backend
// (2 x RADIO_LUGAR_KM). No es un error del buscador: todavia no
// llegamos ahi, y el banner de fuera de zona lo dice y lo cuenta.
const UMBRAL_FASE_KM = 30;
// Proxy de "fase activa": con FASE1_PROVINCIAS vacia el backend
// devuelve el padron entero (158 municipios, holgado POR ENCIMA del
// umbral de 150) y el banner se apaga solo — no vamos a decirle a
// nadie que no llegamos cuando llegamos a todo el pais.
const PADRON_COMPLETO = 150;

// Grid: 3 rows x 5 columns = 15 cards per page; la paginacion aparece
// cuando la pagina se llena (POR_PAGINA = 15).

const FILTROS_VACIOS = { text: '', category: '' };

// La maquina de 3 estados + flag "llego" de DISENO.md §1 vive aqui y no en
// useState sueltos: casi todas las transiciones cambian punto, pagina y
// filtros A LA VEZ, y si no se hacen en la misma actualizacion se disparan
// dos consultas (una con la pagina vieja y otra con la nueva).
const ESTADO_INICIAL = {
  modo: 'espera',   // 'espera' (S0) | 'gps' (S1) | 'destino' (S2)
  punto: null,      // centro del circulo: el punto de la ULTIMA consulta
  pos: null,        // ultima posicion GPS conocida
  destino: null,    // cabecera elegida; sirve para ver llegada y salida
  restaurado: false,// el destino viene del localStorage, no de una eleccion
  llego: false,     // ya estuvo dentro del destino; habilita el reset (R3.2)
  filters: FILTROS_VACIOS,
  haBuscado: false,
  pagina: 1,
};

// La vista viaja en la URL (texto, categoria, pagina, punto elegido y el
// modal abierto). Sin esto, "Atras" desde una ficha completa devolvia la
// portada sin NADA de lo que el visitante habia dejado: los filtros vivian
// solo en el reducer y al remontar Home se perdia todo. Lo que NO viaja es
// la posicion exacta del GPS: es dato personal, no un estado que compartir
// en un enlace.
function leerVista(busqueda) {
  const p = new URLSearchParams(busqueda);
  const filtros = { text: p.get('text') || '', category: p.get('category') || '' };
  const pagina = Math.max(1, parseInt(p.get('page'), 10) || 1);
  const lat = parseFloat(p.get('lat'));
  const lng = parseFloat(p.get('lng'));
  const coords = Number.isFinite(lat) && Number.isFinite(lng)
    ? { lat, lng }
    : null;
  const hayVista = Boolean(coords) || Boolean(filtros.text)
    || Boolean(filtros.category) || pagina > 1 || p.has('ficha');
  return {
    filtros,
    pagina,
    coords,
    // "hero=1" = punto elegido pero sin buscar todavia (portada con
    // collage). Sin el, recargar o volver de una ficha caia en la
    // rejilla de resultados aunque el visitante no hubiera buscado.
    hero: p.get('hero') === '1',
    hayVista,
  };
}

// Al montar con una vista en la URL, el punto de la URL entra por la
// misma puerta que "elegir municipio" (modo destino): con GPS cerca manda
// el GPS y con GPS lejos se queda el punto de la URL — las reglas R3 ya
// escritas resuelven el resto sin casos nuevos.
function estadoDesdeVista(vista) {
  if (!vista.hayVista) return ESTADO_INICIAL;
  return {
    ...ESTADO_INICIAL,
    modo: vista.coords ? 'destino' : 'espera',
    punto: vista.coords,
    destino: vista.coords,
    restaurado: Boolean(vista.coords),
    filters: vista.filtros,
    haBuscado: !vista.hero,
    pagina: vista.pagina,
  };
}

function distanciaKm(a, b) {
  const R = 6371;
  const dLat = ((b.lat - a.lat) * Math.PI) / 180;
  const dLng = ((b.lng - a.lng) * Math.PI) / 180;
  const lat1 = (a.lat * Math.PI) / 180;
  const lat2 = (b.lat * Math.PI) / 180;
  const h = Math.sin(dLat / 2) ** 2
    + Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

function elegirPuntoDeMunicipio(estado, destino, restaurado) {
  // R3.3: si la cabecera esta a 5 km o menos de su posicion, es su propio
  // municipio. Lo asume y sigue en GPS — no hay nada que mover.
  if (estado.pos && distanciaKm(destino, estado.pos) <= RADIO_KM) {
    return {
      ...estado,
      destino,
      modo: 'gps',
      punto: estado.pos,
      restaurado: false,
      llego: false,
      pagina: 1,
    };
  }
  // S0/S1 -> S2: el punto pasa a ser la cabecera (o el punto del mapa).
  return {
    ...estado,
    destino,
    modo: 'destino',
    punto: destino,
    restaurado: Boolean(restaurado),
    llego: false,
    pagina: 1,
  };
}

function reducer(estado, accion) {
  switch (accion.type) {
    case 'gps': {
      const pos = accion.pos;
      const base = { ...estado, pos, restaurado: false };

      // S0 -> S1: al abrir, el GPS manda si esta disponible (R3.6).
      if (estado.modo === 'espera') {
        return { ...base, modo: 'gps', punto: pos, llego: false };
      }

      // Lo recordado solo tapa la ausencia de GPS: en cuanto hay posicion
      // real, manda la posicion real (R3.4 "el destino no se reanuda").
      // PERO si esa posicion real esta a mas de 5 km de la cabecera
      // guardada, manda la CABECERA: se siguen consultando los negocios
      // de su municipio y no se cambian los resultados por estar lejos.
      // La siguiente actualizacion ya no entra aqui (restaurado pasa a
      // false) y las reglas S2 -> S1 toman el relevo: al acercarse a 5 km
      // vuelve a GPS solo.
      if (estado.modo === 'destino' && estado.restaurado) {
        if (estado.destino && distanciaKm(pos, estado.destino) > RADIO_KM) {
          return { ...base, modo: 'destino', punto: estado.destino, llego: false };
        }
        return { ...base, modo: 'gps', punto: pos, destino: null, llego: false };
      }

      // S2 -> S1: al entrar a 5 km del destino vuelve a GPS solo, sin
      // boton (R3.1). "llego" queda en true y habilita la salida.
      if (estado.modo === 'destino' && estado.destino
        && distanciaKm(pos, estado.destino) <= RADIO_KM) {
        return { ...base, modo: 'gps', punto: pos, llego: true };
      }

      // Ya en GPS: solo se actualiza la posicion. "punto" NO se mueve: es
      // el ultimo punto CONSULTADO, contra el que se mide R1.a.
      return base;
    }

    case 'municipio':
      if (!accion.cabecera) {
        // Deseleccionar: vuelve a su GPS si lo hay; si no, a espera. Sin
        // punto no se consulta (R1.1), asi que ademas se vuelve a la
        // portada: quitar el municipio es volver a empezar, no quedarse
        // mirando una rejilla vacia.
        const base = {
          ...estado,
          destino: null,
          restaurado: false,
          llego: false,
          pagina: 1,
          haBuscado: false,
        };
        if (estado.pos) return { ...base, modo: 'gps', punto: estado.pos };
        return { ...base, modo: 'espera', punto: null };
      }
      // Elegir municipio (a mano o al restaurarlo de localStorage) fija
      // el punto y lleva al HERO: el overlay de portada se oculta, pero
      // todavia no se consulta nada. La busqueda la lanza el visitante
      // con "Buscar" (o al elegir categoria); hasta entonces ve el
      // collage de destacados de la zona.
      return {
        ...elegirPuntoDeMunicipio(estado, accion.cabecera, accion.restaurado),
        haBuscado: false,
      };

    case 'forzar_gps': {
      const pos = accion.pos || estado.pos;
      if (!pos) return estado;
      // "Mi ubicacion" es explicito: mueve el punto y lleva al HERO (la
      // portada del collage), igual que elegir municipio. La consulta no
      // sale hasta que el visitante pulsa "Buscar".
      //
      // Regla de la cabecera: si hay municipio elegido/recordado y esta
      // posicion queda a mas de 5 km de el, manda la CABECERA: el punto
      // de consulta no se mueve y solo se guarda la posicion nueva. Con
      // la cabecera a 5 km o menos es su propio municipio -> manda su
      // GPS (el punto pasa a la posicion real, mas precisa).
      if (estado.destino && distanciaKm(pos, estado.destino) > RADIO_KM) {
        return {
          ...estado,
          pos,
          modo: 'destino',
          punto: estado.destino,
          restaurado: false,
          pagina: 1,
          haBuscado: false,
        };
      }
      return {
        ...estado,
        pos,
        modo: 'gps',
        punto: pos,
        destino: null,
        restaurado: false,
        llego: false,
        pagina: 1,
        haBuscado: false,
      };
    }

    case 'mover':
      // Refresco automatico por movimiento (R1.a disparo 3) con su throttle
      // de 30 s aplicado antes de llegar aqui.
      if (estado.modo !== 'gps' || !estado.punto) return estado;
      if (distanciaKm(accion.pos, estado.punto) < UMBRAL_MOV_KM) return estado;
      return { ...estado, punto: accion.pos, pagina: 1 };

    case 'reset':
      // R3.2: salir de >5 km del destino DESPUES de haber entrado borra
      // TODO. Si hay posicion GPS, el propio GPS vuelve a ser el punto en el
      // mismo paso: no se deja al usuario en espera con un GPS valido sin
      // usar (R1.1, nunca navegar sin punto activo).
      {
        const base = {
          ...estado,
          destino: null,
          restaurado: false,
          llego: false,
          filters: FILTROS_VACIOS,
          haBuscado: false,
          pagina: 1,
        };
        return estado.pos
          ? { ...base, modo: 'gps', punto: estado.pos }
          : { ...base, modo: 'espera', punto: null };
      }

    case 'buscar': {
      // R2: en cada consulta se conservan texto y categoria y se vuelve a
      // pagina 1. Buscar SIN texto ni categoria ya no vuelve a la portada:
      // muestra todo lo que hay en el radio. La portada es solo el estado
      // sin punto; con punto, el estado previo a la primera busqueda es el
      // hero. Sin punto no hay nada que consultar: se queda el overlay.
      const filters = { ...estado.filters, ...accion.parcial };
      return {
        ...estado,
        filters,
        pagina: 1,
        haBuscado: Boolean(estado.punto),
      };
    }

    case 'pagina':
      return { ...estado, pagina: accion.n };

    default:
      return estado;
  }
}

export default function Home() {
  // La vista de la URL se lee UNA vez, al montar: es lo que permite
  // volver atras desde una ficha completa y encontrar la busqueda tal
  // cual la dejo (filtros, pagina, punto y modal).
  const [vista] = useState(() => leerVista(window.location.search));
  const [estado, dispatch] = useReducer(reducer, vista, estadoDesdeVista);
  const [, setSearchParams] = useSearchParams();
  const navigate = useNavigate();
  const [searchFeatured, setSearchFeatured] = useState([]);
  // Anuncios para la celda destacada: entran solo cuando la busqueda no
  // tiene destacado de pago (destacado primero, anuncio rellena).
  const [searchAds, setSearchAds] = useState([]);
  // Anuncios de VIDEO (negocio marcado): mismas reglas que los
  // destacados (5 km, categoria, texto) y entran solo si el hueco no
  // tiene destacado de pago — la cadena es destacado > video > imagen.
  const [searchVideoAds, setSearchVideoAds] = useState([]);
  const [businesses, setBusinesses] = useState([]);
  const [showContact, setShowContact] = useState(false);
  // Negocio del que el visitante ha pulsado "Corregir" (null = sin modal).
  const [correctionBiz, setCorrectionBiz] = useState(null);
  const [loading, setLoading] = useState(false);
  // La API no contestó (sin red, 500, timeout). Se guarda aparte de
  // "sin resultados" porque los dos pintan la misma lista vacia y el
  // visitante no puede distinguirlos: antes un corte de red se mostraba
  // como "no hay negocios aqui" (o peor, con el overlay mandando a
  // elegir municipio otra vez). Con error hay mensaje propio y reintento.
  const [errorRed, setErrorRed] = useState(false);
  // Contador para reintentar sin que cambie nada mas: se mete en las
  // dependencias del efecto que consulta, y subirlo vuelve a consultar.
  const [revision, setRevision] = useState(0);
  const [totalPages, setTotalPages] = useState(1);
  const [totalResults, setTotalResults] = useState(0);
  const [municipioClave, setMunicipioClave] = useState('');
  const [cabeceras, setCabeceras] = useState([]);
  // Salidas para cuando los resultados vienen vacios (y el
  // «¿quisiste decir…?»): salen del MISMO endpoint que el desplegable
  // de la barra, pero pedido AQUI, una vez visto que no hay nada.
  // null = no hace falta / todavia no hay respuesta.
  const [ayudas, setAyudas] = useState(null);
  // Las categorias se piden AQUI y no en SearchBar: esa barra esta
  // montada DOS veces (escritorio y movil, una oculta por CSS) y cada
  // instancia hacia su propia peticion a /categories/ — dos idas y
  // vuelta en cada carga para el MISMO listado.
  const [categories, setCategories] = useState([]);
  // Aviso de lista de espera de la fase: 'idle' | 'enviando' | 'ok'.
  const [avisoFase, setAvisoFase] = useState('idle');
  // Bundle que corre ESTA pestana (index-BP-pSWLW). Se pinta en el
  // badge de la esquina: es la prueba de si la pestana esta al dia.
  const [version] = useState(() => {
    const src = document.querySelector('script[type="module"]')?.src || '';
    const nombre = (src.split('/').pop() || '').replace(/^index-/, '').replace(/\.js$/, '');
    return nombre || 'desconocida';
  });
  // Se pone con la version nueva cuando NO se puede recargar sola
  // (hay una busqueda encima); null = esta al dia.
  const [versionNueva, setVersionNueva] = useState(null);

  const pendienteRef = useRef(null);
  const ultimaRefrescoRef = useRef(0);
  const temporizadorRef = useRef(null);

  // ------------------------------------------------------------------
  // Las 158 cabeceras: selector manual y respaldo cuando no hay GPS.
  // ------------------------------------------------------------------
  useEffect(() => {
    api.get('/cabeceras/')
      .then(({ data }) => setCabeceras(Array.isArray(data) ? data : []))
      .catch(() => setCabeceras([]));
  }, []);

  // El punto de la URL puede ser una cabecera: cuando llega el padron,
  // se recupera el nombre para que el selector no quede en blanco. Si no
  // coincide con ninguna (un punto arrastrado del mapa) no se toca nada.
  useEffect(() => {
    if (!vista.coords || cabeceras.length === 0) return;
    const cab = cabeceras.find((c) => distanciaKm(vista.coords, c) <= 0.05);
    if (cab) setMunicipioClave(claveCabecera(cab));
  }, [cabeceras, vista.coords]);

  // Mismo trato que las cabeceras: si falla, el selector de categoria
  // queda en "Todas" — se pierde el filtro, no la pagina.
  useEffect(() => {
    api.get('/categories/')
      .then(({ data }) => setCategories(data.results || data || []))
      .catch(() => setCategories([]));
  }, []);

  const restaurarMunicipio = useCallback(() => {
    // R3.4 + R3.6: lo recordado solo entra cuando NO hay GPS. Y si la
    // URL trae su propio punto (la vista a la que se vuelve de una
    // ficha completa), la URL manda: lo recordado no la pisa.
    if (vista.coords) return;
    try {
      const guardado = localStorage.getItem(CLAVE_MUNICIPIO);
      if (!guardado) return;
      const cabecera = JSON.parse(guardado);
      if (!cabecera || typeof cabecera.lat !== 'number'
        || typeof cabecera.lng !== 'number') return;
      setMunicipioClave(claveCabecera(cabecera));
      dispatch({ type: 'municipio', cabecera, restaurado: true });
    } catch {
      // Sin localStorage (modo privado) o dato corrupto: se queda en espera
      // y el usuario elige municipio a mano.
    }
  }, [vista.coords]);

  // ------------------------------------------------------------------
  // GPS. "Mi ubicacion" manda al abrir (R3.6); el watch es el que mueve el
  // punto al andar (R1.a) y detecta llegadas y salidas (R3.1 / R3.2).
  // ------------------------------------------------------------------
  useEffect(() => {
    const aPos = (p) => ({ lat: p.coords.latitude, lng: p.coords.longitude });
    if (!navigator.geolocation) {
      restaurarMunicipio();
      return undefined;
    }
    const geo = navigator.geolocation;
    geo.getCurrentPosition(
      (p) => dispatch({ type: 'gps', pos: aPos(p) }),
      () => restaurarMunicipio(),
      { maximumAge: 60000, timeout: 15000, enableHighAccuracy: false },
    );
    const id = geo.watchPosition(
      (p) => dispatch({ type: 'gps', pos: aPos(p) }),
      () => {},
      { maximumAge: 10000, enableHighAccuracy: false },
    );
    return () => geo.clearWatch(id);
  }, [restaurarMunicipio]);

  // ------------------------------------------------------------------
  // Refresco automatico por movimiento (R1.a) con throttle de 30 s.
  // ------------------------------------------------------------------
  const programarRefresco = useCallback((pos) => {
    pendienteRef.current = pos;
    const refrescar = () => {
      const p = pendienteRef.current;
      if (!p) return;
      pendienteRef.current = null;
      ultimaRefrescoRef.current = Date.now();
      dispatch({ type: 'mover', pos: p });
    };
    const espera = THROTTLE_MS - (Date.now() - ultimaRefrescoRef.current);
    if (espera <= 0) {
      refrescar();
      return;
    }
    // Si cae dentro del throttle no se descarta: se deja el ultimo punto
    // pendiente y se dispara al vencer. Si no, quien camina y se detiene
    // justo en esa ventana se quedaria mirando resultados viejos.
    if (temporizadorRef.current) return;
    temporizadorRef.current = setTimeout(() => {
      temporizadorRef.current = null;
      refrescar();
    }, espera);
  }, []);

  const cancelarRefresco = useCallback(() => {
    if (temporizadorRef.current) {
      clearTimeout(temporizadorRef.current);
      temporizadorRef.current = null;
    }
    pendienteRef.current = null;
  }, []);

  useEffect(() => cancelarRefresco, [cancelarRefresco]);

  useEffect(() => {
    const pos = estado.pos;
    if (!pos) return;

    // R3.2: salir de >5 km del destino ya alcanzado -> borra todo.
    if (estado.modo === 'gps' && estado.llego && estado.destino
      && distanciaKm(pos, estado.destino) > RADIO_KM) {
      cancelarRefresco();
      dispatch({ type: 'reset' });
      return;
    }

    if (estado.modo !== 'gps' || !estado.punto) return;
    if (distanciaKm(pos, estado.punto) < UMBRAL_MOV_KM) return;
    programarRefresco(pos);
  }, [estado, programarRefresco, cancelarRefresco]);

  // ------------------------------------------------------------------
  // Consulta de resultados. Todo el mundo manda lat+lng+radius y NADIE
  // manda city (R3.5): la ciudad ya es coordenadas + 5 km.
  // ------------------------------------------------------------------
  const peticionRef = useRef(0);

  const fetchBusinesses = useCallback(async (pageNum = 1) => {
    const punto = estado.punto;
    if (!punto) return; // R1.1: sin punto activo no se consulta nada.
    // Cada consulta se numera: si llega un cambio de punto mientras esta
    // vuelva, la respuesta vieja se tira en vez de pisar la buena.
    const peticion = peticionRef.current + 1;
    peticionRef.current = peticion;
    const vigente = () => peticionRef.current === peticion;
    setLoading(true);
    setErrorRed(false);
    try {
      const params = {
        page: pageNum, lat: punto.lat, lng: punto.lng, radius: RADIO_KM,
        page_size: POR_PAGINA,
      };
      if (estado.filters.text) params.text = estado.filters.text;
      if (estado.filters.category) params.category = estado.filters.category;
      const { data } = await api.get('/businesses/', { params });
      if (!vigente()) return;
      const recibidas = data.results || [];
      const cuenta = data.count || 0;
      const paginas = Math.max(1, Math.ceil(cuenta / POR_PAGINA));
      setBusinesses(recibidas);
      setTotalResults(cuenta);
      setTotalPages(paginas);

      // La cuenta puede BAJAR entre visitas: una ficha sale de la zona,
      // se borra o cambia de estado, y el total de paginas se encoge. Sin
      // este recorte te quedabas clavado en una pagina vacia que solo
      // pintaba el overlay de "sin resultados" — que ademas es mentira
      // (si hay resultados, en la ultima pagina) y del que no se sale
      // pulsando "Siguiente", porque no hay siguiente. Se vuelve a la
      // ultima pagina buena; si la lista quedo vacia del todo, a portada
      // (paginas = 1), donde "sin resultados" si es cierto.
      if (pageNum > paginas) {
        dispatch({ type: 'pagina', n: paginas });
        return;
      }

      // Destacados del buscador: R1.2 entran en el MISMO filtro de 5 km.
      // Los anuncios (celda de publicidad) se piden EN PARALELO: la
      // decision de quien ocupa la celda es aqui — destacado primero,
      // anuncio rellena — y cada lista rota por su cuenta. Un fallo de
      // una lista no borra la otra (catch propio) ni enciende el aviso
      // de red: eso es solo para el listado principal.
      const searchParams = {
        lat: punto.lat, lng: punto.lng, radius: RADIO_KM,
      };
      if (estado.filters.text) searchParams.text = estado.filters.text;
      if (estado.filters.category) searchParams.category = estado.filters.category;
      const [feat, vid, anun] = await Promise.all([
        api.get('/businesses/featured-by-search/', { params: searchParams })
          .catch(() => ({ data: [] })),
        // El video del negocio marcado viaja con los MISMOS parametros
        // que los destacados (5 km, categoria, texto): el backend aplica
        // radio —y el municipio del punto— y categoria; el texto no
        // recorta la publicidad.
        api.get('/video-anuncios/', { params: searchParams })
          .catch(() => ({ data: [] })),
        api.get('/anuncios/', {
          params: estado.filters.category
            ? { category: estado.filters.category }
            : {},
        }).catch(() => ({ data: [] })),
      ]);
      if (!vigente()) return;
      setSearchFeatured(Array.isArray(feat.data) ? feat.data : []);
      setSearchVideoAds(Array.isArray(vid.data) ? vid.data : []);
      setSearchAds(Array.isArray(anun.data) ? anun.data : []);
    } catch (err) {
      if (!vigente()) return;
      console.error('Error fetching businesses:', err);
      setBusinesses([]);
      setTotalResults(0);
      setTotalPages(1);
      setSearchFeatured([]);
      setSearchVideoAds([]);
      setSearchAds([]);
      // Sin esto el visitante veia la lista vacia y creia que la zona no
      // tenia negocios: un corte de red y un sitio sin resultados se
      // pintaban IDENTICOS.
      setErrorRed(true);
    } finally {
      if (vigente()) setLoading(false);
    }
  }, [estado.punto, estado.filters]);

  useEffect(() => {
    if (estado.haBuscado) fetchBusinesses(estado.pagina);
  }, [fetchBusinesses, estado.haBuscado, estado.pagina, revision]);

  // ------------------------------------------------------------------
  // Las salidas de "sin resultados". Se piden SOLO cuando ya se vio el
  // vacio (sin texto no hay nada que corregir ni sugerir: ahi manda el
  // historial del propio dispositivo). Es la misma llamada que hace el
  // desplegable de la barra, pero a demanda: una sola por consulta
  // fallida, sin retardo y sin colar nada en las metricas.
  // ------------------------------------------------------------------
  useEffect(() => {
    const vacio = estado.haBuscado && Boolean(estado.punto)
      && Boolean(estado.filters.text)
      && !loading && !errorRed && totalResults === 0;
    if (!vacio) {
      setAyudas(null);
      return undefined;
    }
    let vivo = true;
    const { lat, lng } = estado.punto;
    api.get('/businesses/sugerencias/', {
      params: { text: estado.filters.text, lat, lng },
    })
      .then(({ data }) => { if (vivo) setAyudas(data); })
      .catch(() => { if (vivo) setAyudas(null); });
    return () => { vivo = false; };
  }, [estado.haBuscado, estado.punto, estado.filters.text,
      loading, errorRed, totalResults]);

  // ------------------------------------------------------------------
  // Portada: ya no se piden destacados sin buscar (R4.1 retirado); los
  // destacados solo salen de una busqueda (dentro de la rejilla de
  // resultados). Lo
  // que si se borra es lo que hubiera de una consulta anterior: sin
  // punto activo no hay circulo de 5 km que mostrar.
  // ------------------------------------------------------------------
  useEffect(() => {
    if (estado.punto) return undefined;
    setBusinesses([]);
    setSearchFeatured([]);
    setSearchVideoAds([]);
    setSearchAds([]);
    setTotalResults(0);
    setTotalPages(1);
    // Cambiar de punto es una consulta NUEVA: el aviso de la anterior no
    // pinta nada aqui (si fallo la de Moca, el de Santiago no arranca
    // arrastrandolo).
    setErrorRed(false);
    return undefined;
  }, [estado.punto]);

  // ------------------------------------------------------------------
  // La URL es el estado de la vista: lo que se consulta viaja en ella
  // (replace, sin entradas nuevas por cada cambio) para que "Atras" o
  // un enlace lo devuelvan tal cual. Solo lo NO derivado del GPS se
  // escribe: la posicion exacta del visitante jamas entra en la URL.
  // ------------------------------------------------------------------
  useEffect(() => {
    const p = new URLSearchParams(window.location.search);
    // Ya no hay modal intermedio: si un enlace viejo trae ?ficha=, se
    // limpia al pasar por el Home (la tarjeta navega a /business/:slug).
    p.delete('ficha');
    const poner = (k, v) => { if (v) p.set(k, v); else p.delete(k); };
    poner('text', estado.filters.text);
    poner('category', estado.filters.category);
    poner('page', estado.pagina > 1 ? String(estado.pagina) : '');
    poner('lat', estado.destino ? String(estado.destino.lat) : '');
    poner('lng', estado.destino ? String(estado.destino.lng) : '');
    // Hero = punto elegido, sin busqueda todavia. Asi recargar (o volver
    // desde una ficha) devuelve al collage, no a una rejilla que nadie
    // pidio.
    poner('hero', estado.punto && !estado.haBuscado ? '1' : '');
    const qs = p.toString();
    const actual = window.location.search.replace(/^\?/, '');
    if (qs === actual) return;
    setSearchParams(qs ? `?${qs}` : '', { replace: true });
  }, [estado.filters, estado.pagina, estado.destino, estado.punto, estado.haBuscado, setSearchParams]);

  // La tarjeta (y cada hueco del collage) abre DIRECTAMENTE la ficha
  // completa. El modal previo solo era una antesala de su boton "Ver
  // ficha completa": un paso de mas para el mismo destino.
  const abrirFicha = (biz) => {
    if (!biz?.slug) return;
    navigate(`/business/${biz.slug}`);
  };

  // Pestañas viejas: una pestaña abierta se queda con el bundle con el
  // que se cargo y no se entera del deploy (teselas 403, sombra sin
  // ver, barra del ancho antiguo...). Cada minuto se mira si el
  // index.html del servidor apunta a otro bundle. En portada y sin nada
  // abierto se recarga sola; con una busqueda encima NO se arrastra la
  // recarga (se perdia todo lo buscado): se pone el aviso en pantalla
  // y decide el usuario. Antes este chequeo se salia sin avisar cuando
  // habia busqueda, y ahi la pestana NUNCA se actualizaba.
  useEffect(() => {
    const id = setInterval(async () => {
      try {
        const r = await fetch(window.location.origin + window.location.pathname, { cache: 'no-store' });
        if (!r.ok) return;
        const html = await r.text();
        const servido = (html.match(/assets\/(index-[\w-]+\.js)/) || [])[1];
        const mio = (document.querySelector('script[type="module"]')?.src || '').split('/').pop();
        if (!servido || !mio || servido === mio) {
          setVersionNueva(null);
          return;
        }
        if (estado.haBuscado || correctionBiz || showContact) {
          setVersionNueva(servido);
          return;
        }
        window.location.reload();
      } catch {
        // sin red no se recarga: se reintenta en el siguiente minuto
      }
    }, 60000);
    return () => clearInterval(id);
  }, [estado.haBuscado, correctionBiz, showContact]);

  const handleSearch = (parcial) => {
    dispatch({ type: 'buscar', parcial });
    // Lanzada la busqueda, lo tecleado pasa al historial del
    // DISPOSITIVO (localStorage): es con lo que el desplegable de la
    // barra rellena "tus busquedas recientes". Un "Ver todo" sin texto
    // no es algo que nadie quiera repetir, asi que no entra.
    const texto = (parcial.text !== undefined ? parcial.text : estado.filters.text) || '';
    if (texto.trim()) guardarReciente(texto);
  };

  // Reintenta la consulta que fallo. Sube el contador de revision, que
  // esta en las dependencias del efecto que consulta: no hay que repetir
  // la logica ni refrescar nada mas (punto, pagina y filtros se quedan
  // como estaban).
  const reintentar = () => setRevision((n) => n + 1);

  const handlePageChange = (newPage) => {
    dispatch({ type: 'pagina', n: newPage });
    // El scroll lo hace .right-results-scroll (flex:1 con overflow dentro
    // del panel): apuntar solo a .right-panel no subia de sitio porque
    // ese contenedor no es el que se desplaza. En movil, en cambio,
    // .home-layout pasa a height:auto y el scroll es del documento, asi
    // que se cubren los tres caminos posibles; los que no scrolleen son
    // un no-op.
    document.querySelector('.right-results-scroll')?.scrollTo(0, 0);
    document.querySelector('.right-panel')?.scrollTo(0, 0);
    window.scrollTo(0, 0);
  };

  const elegirMunicipio = (clave) => {
    if (!clave) {
      try { localStorage.removeItem(CLAVE_MUNICIPIO); } catch { /* sin storage */ }
      setMunicipioClave('');
      dispatch({ type: 'municipio', cabecera: null });
      return;
    }
    const cabecera = cabeceras.find((c) => claveCabecera(c) === clave);
    if (!cabecera) return;
    try { localStorage.setItem(CLAVE_MUNICIPIO, JSON.stringify(cabecera)); } catch { /* sin storage */ }
    setMunicipioClave(clave);
    dispatch({ type: 'municipio', cabecera });
  };

  const pedirGps = () => {
    if (!navigator.geolocation) return;
    navigator.geolocation.getCurrentPosition(
      (p) => dispatch({
        type: 'forzar_gps',
        pos: { lat: p.coords.latitude, lng: p.coords.longitude },
      }),
      () => {},
      { enableHighAccuracy: true, timeout: 10000, maximumAge: 0 },
    );
  };

  // FASE1: el punto activo esta a mas de UMBRAL_FASE_KM de cualquier
  // cabecera de fase (la lista ya viene recortada del backend). La
  // segunda condicion apaga el banner con el padron completo, que es
  // como se ve la web si se vacia FASE1_PROVINCIAS.
  const fueraDeZona = Boolean(estado.punto)
    && cabeceras.length > 0
    && cabeceras.length < PADRON_COMPLETO
    && !cabeceras.some(
      (cab) => distanciaKm(estado.punto, cab) <= UMBRAL_FASE_KM,
    );

  // "Espaillat, Santiago, La Vega y Hermanas Mirabal" salido de los
  // datos: si cambian las provincias de fase, el texto cambia solo.
  const provinciasFase = useMemo(() => {
    const nombres = [...new Set(cabeceras.map((cab) => cab.provincia))];
    if (nombres.length <= 1) return nombres.join('');
    return `${nombres.slice(0, -1).join(', ')} y ${nombres[nombres.length - 1]}`;
  }, [cabeceras]);

  const avisarFase = async () => {
    if (!estado.punto || avisoFase !== 'idle') return;
    setAvisoFase('enviando');
    try {
      // Solo un contador agregado (dia x evento x lugar): sin correos,
      // sin cookies, sin nada del usuario (ver views.interes).
      await api.post(
        `/interes/?lat=${estado.punto.lat}&lng=${estado.punto.lng}`,
      );
      setAvisoFase('ok');
    } catch {
      // Sin red no se pierde nada: el boton vuelve a estar disponible.
      setAvisoFase('idle');
    }
  };

  const sinPunto = !estado.punto;
  // Cero FICHAS que coincidan con lo buscado. Se mira el contador de
  // resultados y no la rejilla: los anuncios NO son resultados, y
  // antes un anuncio rellenaba el hueco vacio y el mensaje de salida
  // ("¿y ahora que hago?") no llegaba a verse nunca.
  const ceroFichas = !loading && !errorRed && totalResults === 0;

  // La fila rota por pagina (peticion del usuario: "que cada destacado
  // aparezca en las paginas de resultados"): pagina 1 el primero, pagina
  // 2 el segundo, y si se acaban, se vuelve a empezar. Asi todos los
  // destacados que coinciden con la busqueda dentro de los 5 km se
  // llegan a ver. El destacado del fragmento tambien viene dentro de los
  // resultados normales (la API lo busca igual): se quita de la lista
  // para que el mismo negocio no salga repetido en la misma pagina.
  const destacadoMostrado = searchFeatured.length
    ? searchFeatured[(estado.pagina - 1) % searchFeatured.length]
    : undefined;
  // La celda tiene TRES niveles: destacado de pago primero; si no hay,
  // el anuncio de VIDEO del negocio marcado; y si tampoco, el anuncio
  // de imagen del panel (destacado > video > imagen). Cada nivel rota
  // por su propia lista y solo entra si los anteriores estan vacios —
  // un negocio que pago nunca pierde su celda.
  const videoMostrado = searchFeatured.length === 0 && searchVideoAds.length
    ? searchVideoAds[(estado.pagina - 1) % searchVideoAds.length]
    : undefined;
  const anuncioMostrado = searchFeatured.length === 0
    && searchVideoAds.length === 0 && searchAds.length
    ? searchAds[(estado.pagina - 1) % searchAds.length]
    : undefined;
  const esDestacadoMostrado = (biz) => {
    if (!destacadoMostrado) return false;
    if (biz.id != null && destacadoMostrado.id != null) {
      return biz.id === destacadoMostrado.id;
    }
    return biz.slug === destacadoMostrado.slug;
  };
  // El negocio del video tampoco sale repetido: mientras su tarjeta
  // ocupa la celda, se quita de la lista normal (mismo candado que el
  // destacado de arriba).
  const esVideoMostrado = (biz) => {
    if (!videoMostrado) return false;
    if (biz.id != null && videoMostrado.id != null) {
      return biz.id === videoMostrado.id;
    }
    return biz.slug === videoMostrado.slug;
  };
  // Sin punto activo no hay circulo de 5 km que trazar. El overlay es toda
  // la pantalla, asi que tiene que decir ademas como salir de ahi.
  const avisoSinPunto = sinPunto
    ? 'Elige tu municipio o activa tu ubicación para empezar'
    : null;

  // Quien ocupa la celda (destacado > video > imagen) sigue aqui con
  // cero resultados: "un negocio que pago nunca pierde su celda". Lo
  // que SI cambia es donde se pinta — la carta de caminos entra PRIMERO
  // y ocupa una fila entera, y la celda queda debajo, sin dejar un
  // hueco vacio a su derecha.
  const hayCelda = Boolean(destacadoMostrado || videoMostrado
    || anuncioMostrado);
  const hayFiltros = Boolean(estado.filters.text || estado.filters.category);
  // Con filtros encima y cero fichas -> caminos de salida: hay algo que
  // corregir y algo que quitar. Sin filtros no hay nada de eso y manda
  // el overlay de siempre, pero SOLO si tampoco hay celda (con celda,
  // la celda es lo que se ve, como hasta ahora).
  const panelCaminos = ceroFichas && hayFiltros;
  const overlayVacio = ceroFichas && !hayFiltros && !hayCelda;

  // Municipio del selector, para el copy del hero ("Destacados en Moca").
  // Con GPS sin municipio se queda vacio y el hero dice "cerca de ti".
  const lugar = useMemo(() => {
    const cab = cabeceras.find((c) => claveCabecera(c) === municipioClave);
    return cab ? cab.municipio : '';
  }, [cabeceras, municipioClave]);

  // Donde se esta buscando. Con el mismo criterio que las metricas (la
  // cabecera mas cercana del padron) para que lo que dice la barra y lo
  // que cuenta el backend sean la misma cosa. Muy lejos de cualquier
  // cabecera — o con el padron sin cargar — se dice "tu zona" antes que
  // inventar un municipio.
  const donde = useMemo(() => {
    if (!estado.punto) return '';
    let mejor = null;
    cabeceras.forEach((cab) => {
      const d = distanciaKm(estado.punto, cab);
      if (!mejor || d < mejor.d) mejor = { cab, d };
    });
    if (!mejor) return 'tu zona';
    if (mejor.d <= 0.05) return mejor.cab.municipio;
    if (mejor.d <= RADIO_KM) return `cerca de ${mejor.cab.municipio}`;
    return 'tu zona';
  }, [estado.punto, cabeceras]);

  // El nombre de la categoria para poder escribirlo en la linea de
  // contexto: sin esto habria que decir "categoría 7" o no decir nada.
  const categoriaNombre = useMemo(() => {
    if (!estado.filters.category) return '';
    const cat = categories.find(
      (c) => String(c.id) === String(estado.filters.category)
        || c.slug === estado.filters.category,
    );
    return cat ? cat.name : '';
  }, [categories, estado.filters.category]);

  // Los caminos que se ofrecen cuando no hay resultados: lo parecido
  // que encontro el backend (fichas, categorias y lo que mas se busca),
  // las busquedas del propio visitante y — cuando aun asi quedan pocos
  // (o no hay texto, que es cuando no existe nada de lo anterior) —
  // cambiarse de categoria. La regla: NUNCA repetir lo tecleado como
  // si fuera un camino nuevo.
  const rutas = useMemo(() => {
    const salida = [];
    const vistos = new Set();
    const meter = (texto, extra) => {
      const clave = normalizar(texto);
      if (!clave || vistos.has(clave)) return;
      // Una fila de TEXTO igual a lo tecleado no lleva a ninguna
      // parte. La de categoria si: al clicar se limpia el texto y se
      // aplica el filtro, que es justo lo que no habia funcionado.
      if (!extra && clave === normalizar(estado.filters.text)) return;
      vistos.add(clave);
      salida.push({ texto, ...extra });
    };
    (ayudas?.negocios || []).forEach((n) => meter(n.texto));
    (ayudas?.categorias || []).forEach((c) => meter(c.texto, { category: c.id }));
    (ayudas?.populares || []).forEach((t) => meter(t));
    recientes().slice(0, 3).forEach((t) => meter(t));
    // Ultimo recurso, y TAMBIEN la unica salida cuando el texto viene
    // vacio: sin texto no hay correccion ni termino popular que
    // ofrecer, y quedarse sin caminos seria dejarle en un callejon.
    if (!estado.filters.text || salida.length < 4) {
      categories
        .filter((c) => String(c.id) !== String(estado.filters.category))
        .slice(0, 6)
        .forEach((c) => meter(c.name, { category: c.id }));
    }
    return salida.slice(0, 8);
  }, [ayudas, categories, estado.filters.text, estado.filters.category]);

  // Erratas en servicio: si hay resultados pero NI UNO de ellos
  // contiene lo tecleado tal cual, ha entrado la tolerancia a erratas
  // (o ha casado por descripcion) y conviene decirlo. Se mira en los
  // campos que busca el backend (nombre, categoria y las dos
  // descripciones), ya normalizados: sin tildes a mano.
  const parecido = useMemo(() => {
    const texto = normalizar(estado.filters.text);
    const palabras = texto.split(' ').filter((t) => t.length >= 4);
    if (!palabras.length || loading || totalResults === 0) return false;
    return !businesses.some((biz) => {
      const campos = normalizar([
        biz.name, biz.category_name, biz.short_description, biz.description,
      ].filter(Boolean).join(' '));
      return palabras.every((palabra) => campos.includes(palabra));
    });
  }, [estado.filters.text, businesses, loading, totalResults]);

  const searchProps = {
    filters: estado.filters,
    onSearch: handleSearch,
    hasSearched: estado.haBuscado,
    onGeolocate: pedirGps,
    cabeceras,
    municipioClave,
    onMunicipio: elegirMunicipio,
    categories,
    // Centro del circulo activo: con el, las sugerencias de la barra
    // se recortan al MISMO radio que la busqueda (5 km).
    punto: estado.punto,
  };
  return (
    // <main> (y no un div): da el landmark de contenido principal y
    // el id que apunta el "Saltar al contenido". La clase manda en el
    // CSS, asi que el cambio de etiqueta no se nota en el dibujo.
    <main className="home-layout" id="contenido" tabIndex={-1}>
      {/* Cabecera a todo el ancho: debajo van la barra en linea y el
          contenido (hero o rejilla de resultados). */}
      <div className={`right-brand ${estado.haBuscado ? 'right-brand--compact' : ''}`}>
        <h1 className="right-brand-title" onClick={() => window.location.reload()} style={{ cursor: 'pointer' }}>Buscando<span className="right-brand-accent">Ando</span></h1>
        {/* A la derecha del logo, casi en el borde de la cabecera */}
        <button className="contact-link" onClick={() => setShowContact(true)}>Contáctanos</button>
      </div>

      {/* Menu + buscador en una sola fila bajo la cabecera. Sigue
          visible con el overlay de portada: por ahi se elige municipio
          o se activa el GPS. */}
      <div className="home-toolbar">
        <SearchBar {...searchProps} />
      </div>

      <div className="right-panel">
        {/* FASE1: fuera de las provincias de fase no hay fichas cerca y
            el buscador no tiene la culpa. Se dice (el texto sale de los
            datos, no esta escrito a mano) y se puede contar con el mismo
            contador del resto de metricas: POST /api/interes/. */}
        {fueraDeZona && (
          <div className="fase-banner">
            <div className="fase-banner__textos">
              <strong className="fase-banner__titulo">Todavía no llegamos a tu zona</strong>
              <span className="fase-banner__texto">
                BuscandoAndo está empezando en {provinciasFase}. Todavía no hay fichas cerca de ti.
              </span>
            </div>
            <div className="fase-banner__acciones">
              {avisoFase === 'ok' ? (
                <span className="fase-banner__ok" role="status">
                  ¡Anotado! Ya sabemos que quieres que lleguemos a tu zona.
                </span>
              ) : (
                <button
                  className="fase-banner__btn"
                  onClick={avisarFase}
                  disabled={avisoFase === 'enviando'}
                >
                  {avisoFase === 'enviando' ? 'Enviando…' : 'Quiero que lleguen aquí'}
                </button>
              )}
              <button
                className="fase-banner__escribir"
                onClick={() => setShowContact(true)}
              >
                o escríbenos
              </button>
            </div>
          </div>
        )}

        {estado.haBuscado ? (
          <>
            <div className="right-section-header">
              <h2>{loading ? 'Buscando...' : `${totalResults} resultado${totalResults !== 1 ? 's' : ''}`}</h2>
              {/* La linea de contexto: DONDE se mira y con QUE filtro.
                  La rejilla por si sola no lo dice, y es la pregunta
                  que primero se hace quien no encuentra lo suyo. */}
              <p className="busqueda-donde">
                Buscando en <strong>{donde}</strong>
                <span className="busqueda-donde__sep" aria-hidden="true">·</span>
                radio {RADIO_KM} km
                <span className="busqueda-donde__sep" aria-hidden="true">·</span>
                {categoriaNombre || 'Todas las categorías'}
              </p>
              {/* Filtros activos, en forma de chips que se quitan de un
                  clic: filtrar DESPUES de buscar es editar la barra de
                  texto, cambiar el select o quitar esto. */}
              {(estado.filters.text || estado.filters.category) && (
                <div className="busqueda-chips" role="group" aria-label="Filtros activos">
                  {estado.filters.text && (
                    <button
                      type="button"
                      className="chip"
                      onClick={() => handleSearch({ text: '' })}
                    >
                      «{estado.filters.text}»
                      <span className="chip__x" aria-hidden="true">✕</span>
                      <span className="sr-only">Quitar el texto buscado</span>
                    </button>
                  )}
                  {estado.filters.category && (
                    <button
                      type="button"
                      className="chip"
                      onClick={() => handleSearch({ category: '' })}
                    >
                      {categoriaNombre || 'Categoría'}
                      <span className="chip__x" aria-hidden="true">✕</span>
                      <span className="sr-only">Quitar el filtro de categoría</span>
                    </button>
                  )}
                </div>
              )}
              {/* Erratas perdonadas EN VIDA: si hay resultados pero ni
                  uno contiene lo tecleado tal cual, lo que se enseña es
                  lo mas parecido que encontro el buscador. Sin esta linea
                  parecia que el buscador habia encontrado otra cosa. */}
              {parecido && (
                <p className="busqueda-nota">
                  Mostrando lo más parecido a «{estado.filters.text}» —
                  las erratas y las tildes no cortan por aquí.
                </p>
              )}
            </div>
            <div className="right-results-scroll">
              {/* Esqueleto mientras responde la API: 15 huecos (POR_PAGINA),
                  la misma pagina 3x5 que despues, para que el cambio a los
                  resultados reales no mueva ni un pixel el layout. */}
              <div className="right-results-list" aria-busy={loading ? 'true' : 'false'}>
                {loading ? (
                  Array.from({ length: POR_PAGINA }, (_, i) => (
                    <div className="skeleton-card" key={`skeleton-${i}`} aria-hidden="true">
                      <div className="skeleton-card__cover" />
                      <div className="skeleton-card__body">
                        <div className="skeleton-card__line skeleton-card__line--title" />
                        <div className="skeleton-card__line" />
                        <div className="skeleton-card__line skeleton-card__line--short" />
                        <div className="skeleton-card__open" />
                      </div>
                      <div className="skeleton-card__footer" />
                    </div>
                  ))
                ) : (
                  <>
                    {/* Destacado DENTRO de la rejilla: celda 2x2
                        (grid-column y grid-row: span 2), es decir, del
                        tamano de 4 tarjetas normales (2x2), ancho y alto
                        (peticion del usuario: "que sean de 2x2, asi se
                        verian mejor"). SOLO UNO por pagina de resultados y
                        ROTANDO: cada pagina enseña el siguiente destacado
                        de la busqueda (destacadoMostrado arriba). Solo si
                        hay destacados que coinciden con la busqueda
                        dentro de los 5 km (a1); no se pinta mientras
                        carga, para no ver el de la consulta anterior
                        saltando. */}
                    {/* Caminos de salida: PRIMERO en el DOM, para que la
                        rejilla le dedique una fila entera. La celda
                        pagada (destacado > video > imagen) sigue
                        saliendo debajo: la carta no la esconde. */}
                    {panelCaminos && (
                      <div className="sin-panel" role="status">
                        <h3 className="sin-panel__titulo">
                          {estado.filters.text
                            ? `Sin resultados para «${estado.filters.text}»`
                            : 'Sin resultados con este filtro'}
                        </h3>
                        <p className="sin-panel__texto">
                          Buscamos a {RADIO_KM} km de {donde}
                          {categoriaNombre ? ` en ${categoriaNombre}` : ''}.
                        </p>

                        {/* La correccion va por DELANTE de todo: es la
                            unica respuesta a "pero si lo escribi bien". */}
                        {ayudas?.correccion && (
                          <button
                            type="button"
                            className="sin-correccion"
                            onClick={() => handleSearch({ text: ayudas.correccion })}
                          >
                            ¿Quisiste decir <strong>«{ayudas.correccion}»</strong>?
                          </button>
                        )}

                        {estado.filters.text && !ayudas && (
                          <p className="sin-panel__espera">
                            Mirando que más se parece a lo que buscabas…
                          </p>
                        )}

                        {rutas.length > 0 && (
                          <div className="sin-rutas">
                            <span className="sin-rutas__sub">Prueba con</span>
                            <div className="sin-chips">
                              {rutas.map((r) => (
                                <button
                                  key={`${r.category != null ? `cat-${r.category}` : 'texto'}-${r.texto}`}
                                  type="button"
                                  className="chip chip--ruta"
                                  onClick={() => (r.category != null
                                    ? handleSearch({ text: '', category: r.category })
                                    : handleSearch({ text: r.texto, category: '' }))}
                                >
                                  {r.texto}
                                </button>
                              ))}
                            </div>
                          </div>
                        )}

                        <button
                          type="button"
                          className="sin-quitar"
                          onClick={() => handleSearch({ text: '', category: '' })}
                        >
                          Quitar los filtros y ver todo en {donde}
                        </button>
                      </div>
                    )}

                    {destacadoMostrado && (
                      <BusinessCard
                        key={destacadoMostrado.id || destacadoMostrado.slug}
                        business={destacadoMostrado}
                        onClick={() => abrirFicha(destacadoMostrado)}
                        onReport={() => setCorrectionBiz(destacadoMostrado)}
                      />
                    )}

                    {/* Segundo nivel de la celda: el VIDEO del negocio
                        marcado como anuncio, cuando no hay destacado
                        que mostrar (destacado > video > imagen). */}
                    {!destacadoMostrado && videoMostrado && (
                      <AnuncioVideoCard
                        key={videoMostrado.id || videoMostrado.slug}
                        anuncio={videoMostrado}
                        onVerFicha={abrirFicha}
                      />
                    )}

                    {/* Tercer nivel: publicidad de imagen del panel,
                        solo si tampoco hay video. */}
                    {!destacadoMostrado && !videoMostrado && anuncioMostrado && (
                      <AnuncioCard
                        key={anuncioMostrado.id}
                        anuncio={anuncioMostrado}
                      />
                    )}

                    {errorRed ? (
                      // La API no contesto. NO es "no hay negocios aqui" y el
                      // overlay de portada tampoco vale: ese overlay mandaba a
                      // elegir municipio o activar GPS a alguien que ya lo
                      // habia hecho y al que simplemente se le cayo la red.
                      <div className="error-red" role="alert">
                        <p className="error-red__titulo">
                          No se pudieron cargar los resultados.
                        </p>
                        <p className="error-red__detalle">
                          Revisa tu conexión a internet y vuelve a intentarlo.
                        </p>
                        <button className="error-red__btn" onClick={reintentar}>
                          Reintentar
                        </button>
                      </div>
                    ) : overlayVacio ? (
                      // Hueco del todo vacio -> overlay de portada en
                      // vez de "No se encontraron negocios"
                      // (DISENO.md a1 / m2).
                      <div className="sin-resultados">
                        <MapOverlay visible hint={avisoSinPunto} />
                      </div>
                    ) : businesses.filter((biz) => !esDestacadoMostrado(biz)
                      && !esVideoMostrado(biz)).map((biz) => (
                      <BusinessCard
                        key={biz.id || biz.slug}
                        business={biz}
                        // Sin tratamiento destacado en la lista normal:
                        // el unico destacado de la pagina es el del
                        // fragmento de arriba (peticion del usuario).
                        featured={false}
                        onClick={() => abrirFicha(biz)}
                        onReport={() => setCorrectionBiz(biz)}
                      />
                    ))}
                  </>
                )}
              </div>

              {/* Pagination */}
              {/* Sin paginacion mientras carga: si no, los botones de la
                  pagina anterior quedaban activos debajo de los esqueletos. */}
              {!loading && totalPages > 1 && (
                <div className="pagination">
                  <button className="pagination-btn" disabled={estado.pagina <= 1} onClick={() => handlePageChange(estado.pagina - 1)}>Anterior</button>
                  <span className="pagination-info">{estado.pagina} / {totalPages}</span>
                  <button className="pagination-btn" disabled={estado.pagina >= totalPages} onClick={() => handlePageChange(estado.pagina + 1)}>Siguiente</button>
                </div>
              )}
            </div>
          </>
        ) : estado.punto ? (
          // Hero: punto elegido (municipio o GPS) y aun sin buscar. El
          // collage muestra destacados/cercanos de la zona.
          <HeroCollage
            punto={estado.punto}
            lugar={lugar}
            onOpen={abrirFicha}
            onVerTodos={() => handleSearch({ text: '', category: '' })}
          />
        ) : (
          // Portada sin punto: el velo blanco de bienvenida de siempre.
          <div className="right-portada">
            <MapOverlay visible hint={avisoSinPunto} />
          </div>
        )}
      </div>

      {correctionBiz && (
        <CorrectionModal business={correctionBiz} onClose={() => setCorrectionBiz(null)} />
      )}

      {showContact && (
        <div className="modal-overlay" onClick={() => setShowContact(false)}>
          {/* .modal-panel, NO .modal-content: esa clase no existe en ningún
              CSS y el modal salía transparente con texto negro sobre el
              overlay oscuro. Ver nota en Home.css. */}
          <div className="modal-panel modal-contact" onClick={e => e.stopPropagation()} role="dialog" aria-modal="true" aria-label="Contáctanos">
            <button className="modal-close" onClick={() => setShowContact(false)} aria-label="Cerrar">&#10005;</button>
            <h2 className="modal-contact-title">Contáctanos</h2>
            <p className="modal-contact-desc">Si quieres anunciarte o comunicarte para cualquier otra sugerencia</p>
            <div className="modal-contact-info">
              <div className="modal-contact-row">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" width="18" height="18">
                  <path d="M4 4h16c1.1 0 2 .9 2 2v12c0 1.1-.9 2-2 2H4c-1.1 0-2-.9-2-2V6c0-1.1.9-2 2-2z"/>
                  <polyline points="22,6 12,13 2,6"/>
                </svg>
                <a href="mailto:herlingrodriguez@gmail.com">herlingrodriguez@gmail.com</a>
              </div>
              <div className="modal-contact-row">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" width="18" height="18">
                  <path d="M22 16.92v3a2 2 0 0 1-2.18 2 19.79 19.79 0 0 1-8.63-3.07 19.5 19.5 0 0 1-6-6 19.79 19.79 0 0 1-3.07-8.67A2 2 0 0 1 4.11 2h3a2 2 0 0 1 2 1.72c.127.96.361 1.903.7 2.81a2 2 0 0 1-.45 2.11L8.09 9.91a16 16 0 0 0 6 6l1.27-1.27a2 2 0 0 1 2.11-.45c.907.339 1.85.573 2.81.7A2 2 0 0 1 22 16.92z"/>
                </svg>
                <a href="tel:8093537242">809-353-7242</a>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Badge de version: deja ver que bundle corre ESTA pestana. Si no
          aparece (o no coincide con el de produccion), la pestana esta
          con cache vieja: es lo primero que hay que mirar. */}
      <div className="version-badge" title="Versión desplegada en esta pestaña">
        v{version}
      </div>

      {/* Aviso de version nueva: solo cuando NO se puede recargar sola
          (hay una busqueda encima y se perdia su estado). */}
      {versionNueva && (
        <div className="version-aviso" role="status">
          <span>Nueva versión publicada</span>
          <button className="version-aviso__btn" onClick={() => window.location.reload()}>
            Recargar
          </button>
          <button
            className="version-aviso__cerrar"
            aria-label="Descartar aviso"
            onClick={() => setVersionNueva(null)}
          >
            &#10005;
          </button>
        </div>
      )}
    </main>
  );
}
