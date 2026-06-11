/**
 * Парсеры для каждой торговой площадки.
 * Извлекают: артикул/id, название, цену, URL картинки.
 */

const PARSERS = {
  wildberries: {
    match: () => location.hostname.includes('wildberries.ru'),

    extract: () => {
      // Артикул из URL: /catalog/165805561/detail.aspx
      const urlMatch = location.pathname.match(/\/catalog\/(\d+)/);
      const article = urlMatch ? urlMatch[1] : null;

      // Название
      const titleEl = document.querySelector('[class*="productTitle"]') ||
                      document.querySelector('h1') ||
                      document.querySelector('h2[class*="productTitle"]');
      const name = titleEl?.textContent?.trim() || '';

      // Цена
      const priceEl = document.querySelector('[class*="price-block"] [class*="price"], [class*="PriceBlock"] [class*="price"], [class*="final-price"], [class*="danger"]');
      let price = null;
      if (priceEl) {
        price = parsePrice(priceEl.textContent);
      }
      // Fallback: ищем любую цену на странице
      if (!price) {
        const allPrices = document.querySelectorAll('[class*="price"], [class*="Price"], [class*="cost"], [class*="Cost"]');
        for (const el of allPrices) {
          const p = parsePrice(el.textContent);
          if (p && p > 10) { price = p; break; }
        }
      }

      // Картинка
      const imgEl = document.querySelector('[class*="productPage"] img[src*="wbbasket"], img[alt*="Product image"], [class*="preview"] img[src*="wbbasket"]');
      const imageUrl = imgEl?.getAttribute('src') || '';

      return { platform: 'wildberries', article, name, price, imageUrl, url: location.href };
    }
  },

  ozon: {
    match: () => location.hostname.includes('ozon.ru'),

    extract: () => {
      // Артикул из URL: /product/.../3311626/
      const urlMatch = location.pathname.match(/(\d{5,})\/?$/);
      const article = urlMatch ? urlMatch[1] : null;

      // Название
      const titleEl = document.querySelector('[class*="Headline550Medium"], h1[class*="pdp"]');
      const name = titleEl?.textContent?.trim() || document.title?.replace(/[–—] Ozon/i, '').trim() || '';

      // Цена
      const priceEl = document.querySelector('[class*="Headline600Large"], [class*="price"], [class*="tsHeadline"], [data-widget="webPrice"]');
      let price = null;
      if (priceEl) {
        price = parsePrice(priceEl.textContent);
      }

      // Картинка (первое изображение в галерее)
      const imgEl = document.querySelector('img[elementtiming*="lcp_eltiming_webGallery"], img[class*="pdp_v8"], img[class*="pdp_v9"], [class*="gallery"] img[src*="ozone.ru"]');
      const imageUrl = imgEl?.getAttribute('src') || '';

      return { platform: 'ozon', article, name, price, imageUrl, url: location.href };
    }
  },

  yandexMarket: {
    match: () => location.hostname.includes('market.yandex.ru'),

    extract: () => {
      // ID товара из URL
      const urlMatch = location.pathname.match(/\/product\/(\d+)/);
      const article = urlMatch ? urlMatch[1] : null;

      // Название
      const titleEl = document.querySelector('[data-auto="productCardTitle"], h1[data-additional-zone="title"]');
      const name = titleEl?.textContent?.trim() || '';

      // Цена
      const priceEl = document.querySelector('[class*="price-term"], [data-auto="price"], [class*="ds-text_color_price"]');
      let price = null;
      if (priceEl) {
        price = parsePrice(priceEl.textContent);
      }

      // Картинка
      const imgEl = document.querySelector('[data-auto="media-viewer-gallery"] img[src*="avatars.mds.yandex.net"], [data-auto="media-viewer"] img[src*="mds.yandex"]');
      const imageUrl = imgEl?.getAttribute('src') || '';

      return { platform: 'yandexMarket', article, name, price, imageUrl, url: location.href };
    }
  }
};

/**
 * Парсит цену из текста: убирает мусор, возвращает число.
 * "249 ₽" → 249, "1 299 ₽" → 1299
 */
function parsePrice(text) {
  if (!text) return null;
  const cleaned = text.replace(/[^0-9.,\s]/g, '').replace(/\s/g, '').replace(',', '.');
  const num = parseFloat(cleaned);
  return isNaN(num) ? null : num;
}

/**
 * Определяет, на какой площадке мы находимся, и парсит данные.
 */
function extractProductData() {
  for (const [, parser] of Object.entries(PARSERS)) {
    if (parser.match()) {
      return parser.extract();
    }
  }
  return null;
}

// Экспорт для content script
if (typeof module !== 'undefined' && module.exports) {
  module.exports = { PARSERS, parsePrice, extractProductData };
}
