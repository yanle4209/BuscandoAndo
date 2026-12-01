"""Correccion de erratas para las sugerencias del buscador.

La barra enseña sugerencias mientras se teclea y, sobre todo, tiene
que decirle a la persona lo que el buscador YA hace pero no contaba:
que tolera erratas. Si "pnaaderia" devuelve tres panaderias, nadie lo
nota; si devuelve CERO, la unica salida es devolver la pregunta
«¿quisiste decir panaderia?» — y eso exige saber cual de las palabras
tecleadas no esta en ningun titulo de la zona.

El criterio es el MISMO que ``busqueda``: palabras normalizadas
(sin tildes, minusculas), tolerancia de ``difflib`` con el umbral
0.81 y ninguna correccion por debajo de cuatro letras (``sol`` contra
``sal`` es ruido, no una errata). Aqui no se puntua nada: solo se
compara lo tecleado contra el vocabulario de la zona.

Las tres condiciones de ``corregir``:

* la palabra NO aparece tal cual en ningun candidato (si aparece, no
  hay nada que corregir: el resultado ya llega);
* mide cuatro letras o mas (mismo ``MIN_PARECIDA`` que la busqueda);
* si tiene una gemela en el vocabulario a partir del umbral, esa es la
  correccion; sin gemela, la palabra se queda como esta.

Devuelve la frase corregida completa (no la palabra suelta) para que
la barra pueda ofrecer «buscar en su lugar» con lo que ya entiende el
buscador.
"""
import difflib

from . import busqueda
from .geografia import normalizar

# Vocabulario de la zona: hasta cuantos NOMBRES de la zona se miran
# para corregir. El radio de 5 km trae cientos de filas, no miles; el
# tope solo evita que un radio mal montado recorra la base entera.
TOPE_VOCABULARIO = 5000

# Cuanto se devuelve de cada tipo en ``GET /sugerencias/``: la barra
# enseña una lista corta debajo del input, y mas de cinco entradas por
# tipo ya no entran en pantalla ni se leen de un vistazo.
TOPE_NEGOCIOS = 6
TOPE_CATEGORIAS = 4
TOPE_POPULARES = 5

# Palabras de terminos populares que se miran contra lo tecleado: la
# lista agregada se recorta ANTES de puntuar, por si un dia hay miles
# de terminos distintos.
TOPE_TERMINOS = 30

# Dias hacia atras que se miran los terminos populares: es el escaparate
# de "que buscan los demas", no un historico.
DIAS_POPULARES = 14

# Letras minimas de una palabra candidata a gemela: la misma
# MIN_PARECIDA de busqueda, para no corregir "de" por "del".
MINIMA = busqueda.MIN_PARECIDA


def _palabras(textos):
    """El vocabulario (set) de palabras de ``textos``, ya normalizadas."""
    vocabulario = set()
    for texto in textos:
        for palabra in normalizar(texto or '').split():
            if len(palabra) >= MINIMA:
                vocabulario.add(palabra)
    return vocabulario


def corregir(texto, candidatos):
    """La frase corregida, o ``None`` si no hay nada que corregir.

    ``candidatos`` son los textos contra los que se compara: los
    nombres de las fichas de la zona y los de las categorias, tal
    cual llegan de la base (se normalizan aqui).

    Un solo token mal escrito ya corrige la frase entera: quien teclea
    "restarante santiago" quiere la correccion de "restarante", y el
    resto de palabras se queda como las puso.
    """
    textos = [normalizar(c or '') for c in candidatos]
    # Sin vocabulario no hay con que comparar: devolver "correccion"
    # sobre nada seria inventarse una palabra.
    if not any(textos):
        return None

    juntos = ' '.join(textos)
    vocabulario = _palabras(candidatos)

    corregidos = []
    cambiada = False
    for token in busqueda.tokens_de(texto):
        if len(token) < MINIMA or token in juntos:
            corregidos.append(token)
            continue
        gemela = difflib.get_close_matches(
            token, vocabulario, n=1, cutoff=busqueda.UMBRAL,
        )
        if gemela and gemela[0] != token:
            corregidos.append(gemela[0])
            cambiada = True
        else:
            corregidos.append(token)

    if not cambiada:
        return None
    return ' '.join(corregidos)


def categorias_que_casan(texto, filas):
    """Las categorias que casan con ``texto``, de mas a menos parecida.

    ``filas`` son tuplas ``(id, nombre)``. Se puntua con la MISMA
    ``busqueda.puntuacion`` del listado: una categoria entra si todas
    las palabras tecleadas casan con su nombre (tambien con erratas),
    y dentro de eso manda lo mas parecido — la que empieza por lo
    tecleado por delante de la que solo lo contiene.
    """
    tokens = busqueda.tokens_de(texto)
    puntuadas = []
    for categoria_id, nombre in filas:
        puntos = busqueda.puntuacion([normalizar(nombre)], tokens)
        if puntos is not None:
            puntuadas.append((-puntos, normalizar(nombre), nombre,
                              categoria_id))
    puntuadas.sort()
    return [
        {'id': categoria_id, 'texto': nombre}
        for _, _, nombre, categoria_id in puntuadas[:TOPE_CATEGORIAS]
    ]


def populares_que_casan(texto, terminos):
    """Los terminos populares parecidos a ``texto``, en su orden.

    ``terminos`` llega ya agregado y ordenado de mas a menos buscado
    (lo decide la vista). Aqui solo se queda con los que tienen algo
    ver con lo tecleado: cualquier palabra CONTENIDA o casi gemela ya
    basta — para descubrir no hace falta que casen todas.
    """
    tokens = busqueda.tokens_de(texto)
    salen = []
    for termino in terminos:
        normalizado = normalizar(termino)
        palabras = normalizado.split()
        if any(
            token in normalizado
            or (len(token) >= MINIMA
                and difflib.get_close_matches(token, palabras, n=1,
                                              cutoff=busqueda.UMBRAL))
            for token in tokens
        ):
            salen.append(termino)
            if len(salen) >= TOPE_POPULARES:
                break
    return salen
