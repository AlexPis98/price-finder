/**
 * Матчинг товаров между площадками.
 * Приоритет: артикул > название+бренд > pHash
 */

const MATCHER = {
  // Пороги схожести
  pHASH_THRESHOLD: 26,     // pHash до 26 — вероятно тот же товар
  NAME_SIMILARITY: 0.35,   // 35% совпадения имени — достаточно
  TITLE_WEIGHT: 0.7,       // Вес названия в общей оценке

  /**
   * Проверяет, одинаковый ли товар, по всем доступным данным.
   * @param {Object} a - данные товара { article, name, price, imageUrl, platform }
   * @param {Object} b - данные товара
   * @returns {{ match: boolean, score: number, method: string }}
   */
  compare(a, b) {
    const signals = [];

    // 1. Артикул (самый надёжный)
    if (a.article && b.article) {
      const artMatch = a.article === b.article;
      if (artMatch) {
        return { match: true, score: 1.0, method: 'article' };
      }
      // Проверка на похожие артикулы (разные площадки дают свои ID)
      const artDist = this.levenshtein(a.article.toString(), b.article.toString());
      const artSimilarity = 1 - artDist / Math.max(a.article.length, b.article.length);
      signals.push({ type: 'article_similar', score: artSimilarity * 0.5 });
    }

    // 2. Название + бренд
    const nameScore = this.matchNames(a.name, b.name);
    signals.push({ type: 'name', score: nameScore });

    // 3. Бренд (из названия)
    const brandA = this.extractBrand(a.name);
    const brandB = this.extractBrand(b.name);
    if (brandA && brandB) {
      const brandScore = brandA.toLowerCase() === brandB.toLowerCase() ? 0.8 : 0;
      signals.push({ type: 'brand', score: brandScore * this.TITLE_WEIGHT });
    }

    // 4. Ключевые характеристики (модель телефона, тип товара)
    const keyA = this.extractKeyFeatures(a.name);
    const keyB = this.extractKeyFeatures(b.name);
    const keyScore = this.matchKeyFeatures(keyA, keyB);
    signals.push({ type: 'features', score: keyScore });

    // Общий балл
    let totalScore = 0;
    let totalWeight = 0;
    for (const s of signals) {
      totalScore += s.score;
      totalWeight += 1;
    }
    const finalScore = totalWeight > 0 ? totalScore / totalWeight : 0;

    return {
      match: finalScore >= 0.35,
      score: Math.round(finalScore * 100) / 100,
      method: signals.map(s => `${s.type}=${s.score.toFixed(2)}`).join(', '),
      signals: signals.length
    };
  },

  /**
   * Сравнивает названия товаров (fuzzy).
   */
  matchNames(nameA, nameB) {
    if (!nameA || !nameB) return 0;
    const a = nameA.toLowerCase().trim();
    const b = nameB.toLowerCase().trim();

    if (a === b) return 1.0;

    // Разбиваем на слова
    const wordsA = a.split(/[\s,]+/).filter(w => w.length > 2);
    const wordsB = b.split(/[\s,]+/).filter(w => w.length > 2);

    if (wordsA.length === 0 || wordsB.length === 0) return 0;

    // Считаем пересечение значащих слов
    const stopWords = new Set(['на', 'для', 'из', 'с', 'в', 'и', 'не', 'от', 'по', 'за', 'айфон', 'iphone']);
    const significantA = wordsA.filter(w => !stopWords.has(w));
    const significantB = wordsB.filter(w => !stopWords.has(w));

    if (significantA.length === 0 || significantB.length === 0) return 0;

    let matches = 0;
    for (const wa of significantA) {
      // Точное совпадение
      if (significantB.includes(wa)) {
        matches++;
        continue;
      }
      // Частичное совпадение (одно слово содержит другое)
      for (const wb of significantB) {
        if (wa.includes(wb) || wb.includes(wa)) {
          matches += 0.5;
          break;
        }
      }
    }

    const maxLen = Math.max(significantA.length, significantB.length);
    return matches / maxLen;
  },

  /**
   * Извлекает бренд из названия (первое слово заглавными, известные бренды).
   */
  extractBrand(name) {
    if (!name) return null;
    const brands = ['REMAX', 'Remax', 'Samsung', 'Apple', 'Xiaomi', 'Huawei', 'Honor',
                    'Realme', 'OnePlus', 'Google', 'Nothing', 'Sony', 'LG', 'Nokia'];
    for (const brand of brands) {
      if (name.includes(brand)) return brand;
    }
    return null;
  },

  /**
   * Извлекает ключевые характеристики: модель телефона, тип товара.
   */
  extractKeyFeatures(name) {
    if (!name) return { model: null, type: null };
    const lower = name.toLowerCase();
    // Модели iPhone
    const modelMatch = lower.match(/iphone\s*(\d+\s*(pro\s*max|pro|plus|mini)?)/i)
                    || lower.match(/айфон\s*(\d+\s*(про\s*макс|про|плюс|мини)?)/i);
    // Тип товара
    let type = null;
    if (lower.includes('стекл') || lower.includes('glass')) type = 'glass';
    else if (lower.includes('чех') || lower.includes('case')) type = 'case';
    else if (lower.includes('пленк') || lower.includes('film')) type = 'film';
    else if (lower.includes('защит')) type = 'protection';

    return {
      model: modelMatch ? modelMatch[0] : null,
      type
    };
  },

  matchKeyFeatures(a, b) {
    let score = 0;
    let checks = 0;
    if (a.model && b.model) {
      checks++;
      if (a.model === b.model ||
          a.model.includes(b.model) || b.model.includes(a.model)) {
        score++;
      }
    }
    if (a.type && b.type) {
      checks++;
      if (a.type === b.type) score++;
    }
    return checks > 0 ? score / checks : 0;
  },

  /**
   * Расстояние Левенштейна.
   */
  levenshtein(a, b) {
    const m = a.length, n = b.length;
    const dp = Array.from({ length: m + 1 }, () => Array(n + 1).fill(0));
    for (let i = 0; i <= m; i++) dp[i][0] = i;
    for (let j = 0; j <= n; j++) dp[0][j] = j;
    for (let i = 1; i <= m; i++) {
      for (let j = 1; j <= n; j++) {
        dp[i][j] = a[i-1] === b[j-1]
          ? dp[i-1][j-1]
          : Math.min(dp[i-1][j], dp[i][j-1], dp[i-1][j-1]) + 1;
      }
    }
    return dp[m][n];
  }
};

if (typeof module !== 'undefined' && module.exports) {
  module.exports = { MATCHER };
}
