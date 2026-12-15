const SUSPICIOUS_KEYWORDS = [
  'crypto', 'bitcoin', 'ethereum', 'invest', 'investissement', 'arnaque',
  'phishing', 'free money', 'click here', 'cliquez ici', 'urgent',
  'winner', 'gagnant', 'reward', 'double your', 'promo code', 'airdrop',
  'giveaway', '100% free', 'guaranteed', 'western union', 'wire transfer',
  'lottery', 'loterie', 'scam', 'fraude', 'paiement mobile', 'faux post',
  'gagne de l\'argent', 'argent facile', 'devenir riche', 'multi niveau',
  'mlm', 'pyramide', 'pump and dump',
];

const URL_REGEX = /https?:\/\/[^\s]+/gi;
const LETTER_REGEX = /[a-zA-Z]/g;
const CAPS_REGEX = /[A-Z]/g;

async function analyzePost(content, userId, pool) {
  const flags = [];
  const lower = (content || '').toLowerCase();

  // 1. Mots-clés suspects
  const foundKeywords = SUSPICIOUS_KEYWORDS.filter((k) => lower.includes(k));
  if (foundKeywords.length >= 1) {
    flags.push(`Mots-clés suspects: ${foundKeywords.slice(0, 3).join(', ')}`);
  }

  // 2. Majuscules excessives
  const letters = content.match(LETTER_REGEX) || [];
  if (letters.length > 20) {
    const caps = (content.match(CAPS_REGEX) || []).length;
    if (caps / letters.length > 0.6) {
      flags.push('Majuscules excessives');
    }
  }

  // 3. Trop de liens
  const links = content.match(URL_REGEX) || [];
  if (links.length >= 3) {
    flags.push(`Trop de liens (${links.length})`);
  }

  // 4. Contenu dupliqué (1h)
  if (userId && pool && content && content.length > 10) {
    try {
      const recent = await pool.query(
        `SELECT content FROM posts 
         WHERE user_id = $1 AND created_at > NOW() - INTERVAL '1 hour'`,
        [userId]
      );
      if (recent.rows.some((r) => r.content === content)) {
        flags.push('Contenu dupliqué');
      }
    } catch (_) { /* ignore */ }
  }

  const is_flagged = flags.length >= 2;
  return {
    is_flagged,
    alert_message: is_flagged
      ? 'Contenu potentiellement trompeur / faux post détecté'
      : null,
    reasons: flags,
  };
}

module.exports = { analyzePost };
