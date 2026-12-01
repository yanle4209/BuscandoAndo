/**
 * BuscandoAndo Admin — Toast Notifications
 * Shows success/error messages as popup toasts.
 *
 * El panel navega con Turbo (DISENO 15): el contenido cambia sin
 * recargar y DOMContentLoaded no vuelve a dispararse. Por eso todo se
 * engancha ademas en turbo:load, con una guarda propia: si este fichero
 * se evaluo en la carga inicial, su primer turbo:load ES la pagina
 * actual; si Turbo lo inyecto en mitad de una sesion (pagina nueva),
 * DOMContentLoaded no llego y ese turbo:load SI hay que atender.
 */
(function() {
  'use strict';

  var yaCargoElDom = false;

  function arrancarToasts() {

    // Inject toast CSS (la cabecera persiste entre paginas: solo una vez)
    if (!document.getElementById('ba-estilo-toasts')) {
      const style = document.createElement('style');
      style.id = 'ba-estilo-toasts';
      style.textContent = `
      .ba-toast-container {
        position: fixed;
        top: 20px;
        right: 20px;
        z-index: 100000;
        display: flex;
        flex-direction: column;
        gap: 10px;
        max-width: 420px;
      }
      .ba-toast {
        padding: 14px 20px;
        border-radius: 11px;
        font-family: var(--font, sans-serif);
        font-size: 14px;
        font-weight: 600;
        background: #ffffff;
        color: #1f1a1a;
        border: 1px solid var(--border);
        box-shadow: 0 8px 24px rgba(31, 26, 26, 0.18);
        display: flex;
        align-items: flex-start;
        gap: 10px;
        animation: ba-slide-in 0.3s ease;
        cursor: pointer;
        line-height: 1.4;
      }
      .ba-toast--success { background: #ffffff; color: var(--success-ink); border: 1px solid var(--success-line); }
      .ba-toast--error   { background: #ffffff; color: var(--error-fg); border: 1px solid var(--error-strong); }
      .ba-toast--warning { background: #ffffff; color: var(--brown); border: 1px solid var(--yellow); }
      .ba-toast--info    { background: #ffffff; color: var(--info-ink); border: 1px solid var(--info-line); }
      .ba-toast__icon { font-size: 18px; flex-shrink: 0; margin-top: 1px; }
      .ba-toast__body { flex: 1; }
      .ba-toast__title { font-weight: 600; margin-bottom: 2px; }
      .ba-toast__detail { font-weight: 400; opacity: 0.9; font-size: 14px; }
      .ba-toast__close {
        background: none; border: none; color: inherit; font-size: 18px;
        cursor: pointer; opacity: 0.7; padding: 0 0 0 8px; line-height: 1;
      }
      .ba-toast__close:hover { opacity: 1; }
      @keyframes ba-slide-in {
        from { transform: translateX(100%); opacity: 0; }
        to   { transform: translateX(0);    opacity: 1; }
      }
      @keyframes ba-slide-out {
        from { transform: translateX(0);    opacity: 1; }
        to   { transform: translateX(100%); opacity: 0; }
      }
    `;
      document.head.appendChild(style);
    }

    // Create toast container (el cuerpo es nuevo en cada pagina Turbo)
    const container = document.createElement('div');
    container.className = 'ba-toast-container';
    document.body.appendChild(container);

    function showToast(type, title, detail, duration) {
      duration = duration || 5000;
      const icons = {
        success: '&#10003;',
        error: '&#10007;',
        warning: '&#9888;',
        info: '&#8505;'
      };
      const toast = document.createElement('div');
      toast.className = 'ba-toast ba-toast--' + type;
      toast.innerHTML =
        '<span class="ba-toast__icon">' + (icons[type] || '') + '</span>' +
        '<div class="ba-toast__body">' +
          '<div class="ba-toast__title">' + title + '</div>' +
          (detail ? '<div class="ba-toast__detail">' + detail + '</div>' : '') +
        '</div>' +
        '<button class="ba-toast__close">&times;</button>';

      toast.querySelector('.ba-toast__close').addEventListener('click', function() {
        dismissToast(toast);
      });
      toast.addEventListener('click', function() {
        dismissToast(toast);
      });

      container.appendChild(toast);

      if (duration > 0) {
        setTimeout(function() { dismissToast(toast); }, duration);
      }
    }

    function dismissToast(toast) {
      if (toast._dismissing) return;
      toast._dismissing = true;
      toast.style.animation = 'ba-slide-out 0.3s ease forwards';
      setTimeout(function() { toast.remove(); }, 300);
    }

    // --- 1. Show Django messages as toasts ---
    const djangoMsgs = document.querySelectorAll('.messagelist .success, .messagelist .error, .messagelist .warning, .messagelist .info');
    djangoMsgs.forEach(function(el) {
      let type = 'info';
      if (el.classList.contains('success')) type = 'success';
      else if (el.classList.contains('error')) type = 'error';
      else if (el.classList.contains('warning')) type = 'warning';

      const text = el.textContent.trim();
      // Try to extract location hint from error messages
      let detail = '';
      const fieldMatch = text.match(/field[s]?\s+([\w_,\s]+)/i) || text.match(/ campo[s]?\s+([\w_,\s]+)/i);
      if (fieldMatch) {
        detail = 'Campo: ' + fieldMatch[1].trim();
      }
      showToast(type, type === 'success' ? 'Guardado' : type === 'error' ? 'Error' : 'Aviso', detail || text, 6000);
      el.style.display = 'none';
    });

    // Hide the default message list container
    const msgList = document.querySelector('.messagelist');
    if (msgList) msgList.style.display = 'none';

    // --- 2. Intercept form submissions ---
    const forms = document.querySelectorAll('#content-main form');
    forms.forEach(function(form) {
      form.addEventListener('submit', function(e) {
        // Show saving indicator
        showToast('info', 'Guardando...', '', 0);
      });
    });

    // --- 3. Watch for errors after page load (validation errors) ---
    const errorList = document.querySelectorAll('.errornote, .error');
    errorList.forEach(function(el) {
      const text = el.textContent.trim();
      if (text) {
        showToast('error', 'Error de validacion', text, 8000);
        el.style.display = 'none';
      }
    });

    // --- 4. Watch for inline form errors ---
    const inlineErrors = document.querySelectorAll('.inline-group .errors, .inline-group .error');
    inlineErrors.forEach(function(el) {
      const text = el.textContent.trim();
      if (text) {
        showToast('error', 'Error en formulario', text, 8000);
      }
    });

  }

  /**
   * Panel lateral en movil/tablet
   * El CSS superpone #nav-sidebar cuando esta abierto (.shifted) y Django lo
   * deja abierto si el usuario nunca lo ha tocado: en pantalla estrecha eso
   * taparia la pagina entera. Se cierra con el PROPIO boton de Django, para
   * que su estado en memoria y en localStorage queden a tono (si solo se
   * quitase la clase, el primer clic posterior no haria nada).
   */
  function arrancarBarraMovil() {
    if (!window.matchMedia('(max-width: 1024px)').matches) return;
    var main = document.getElementById('main');
    var boton = document.getElementById('toggle-nav-sidebar');
    if (main && boton && main.classList.contains('shifted')) boton.click();
  }

  /**
   * Etiquetas de los inlines tabulares (Horarios, Imagenes)
   * Django no les pone <label>: un lector de pantalla solo oye "campo" sin mas
   * contexto. La cabecera de la columna SI que trae el nombre (th.column-dia ->
   * td.field-dia), asi que se copia a aria-label en cada fila.
   */
  function arrancarEtiquetasInlines() {
    document.querySelectorAll('.inline-group table').forEach(function(tabla) {
      var etiquetas = {};
      tabla.querySelectorAll('thead th[class*="column-"]').forEach(function(th) {
        var m = th.className.match(/(?:^|\s)column-([\w-]+)/);
        if (m) etiquetas[m[1]] = th.textContent.trim().replace(/:$/, '');
      });
      tabla.querySelectorAll('tbody td[class*="field-"]').forEach(function(td) {
        var m = td.className.match(/(?:^|\s)field-([\w-]+)/);
        if (!m || !etiquetas[m[1]]) return;
        td.querySelectorAll('input, select, textarea').forEach(function(campo) {
          if (campo.type === 'hidden' || campo.getAttribute('aria-label')) return;
          campo.setAttribute('aria-label', etiquetas[m[1]]);
        });
      });
    });
  }

  function alCargarPagina() {
    arrancarToasts();
    arrancarBarraMovil();
    arrancarEtiquetasInlines();
  }

  document.addEventListener('DOMContentLoaded', function() {
    yaCargoElDom = true;
    alCargarPagina();
  });
  document.addEventListener('turbo:load', function() {
    if (yaCargoElDom) {
      yaCargoElDom = false;
      return;
    }
    alCargarPagina();
  });
})();
