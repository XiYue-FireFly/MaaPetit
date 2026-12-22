import zhUserAgreement from './zh-CN/user-agreement.md?raw';
import zhRiskDisclaimer from './zh-CN/risk-disclaimer.md?raw';
import zhPrivacyPolicy from './zh-CN/privacy-policy.md?raw';
import enUserAgreement from './en-US/user-agreement.md?raw';
import enRiskDisclaimer from './en-US/risk-disclaimer.md?raw';
import enPrivacyPolicy from './en-US/privacy-policy.md?raw';

export const CURRENT_CONSENT_POLICY_VERSION = '1.0';

export type LegalDocId = 'user-agreement' | 'risk-disclaimer' | 'privacy-policy';

export interface LegalDocumentItem {
  id: LegalDocId;
  fileName: string;
  markdown: string;
}

const DOC_FILE_TO_ID: Record<string, LegalDocId> = {
  'user-agreement.md': 'user-agreement',
  'risk-disclaimer.md': 'risk-disclaimer',
  'privacy-policy.md': 'privacy-policy',
};

function isChineseLocale(language?: string): boolean {
  if (!language || language === 'system') {
    if (typeof navigator !== 'undefined' && navigator.language) {
      return navigator.language.toLowerCase().startsWith('zh');
    }
    return true;
  }
  return language.toLowerCase().startsWith('zh');
}

export function getOfflineLegalDocuments(language?: string): LegalDocumentItem[] {
  const useZh = isChineseLocale(language);
  return [
    {
      id: 'user-agreement',
      fileName: 'user-agreement.md',
      markdown: useZh ? zhUserAgreement : enUserAgreement,
    },
    {
      id: 'risk-disclaimer',
      fileName: 'risk-disclaimer.md',
      markdown: useZh ? zhRiskDisclaimer : enRiskDisclaimer,
    },
    {
      id: 'privacy-policy',
      fileName: 'privacy-policy.md',
      markdown: useZh ? zhPrivacyPolicy : enPrivacyPolicy,
    },
  ];
}

/**
 * Resolve a relative `.md` link inside the offline legal documents (e.g. `risk-disclaimer.md`
 * or `./privacy-policy.md#section`) to the corresponding tab id.
 */
export function resolveLegalDocLink(href: string | null | undefined): LegalDocId | null {
  if (!href) return null;
  const cleaned = href.split('#')[0]?.split('?')[0]?.trim().replace(/^\.\//, '');
  if (!cleaned) return null;
  const basename = cleaned.split('/').pop()?.toLowerCase();
  if (!basename) return null;
  return DOC_FILE_TO_ID[basename] ?? null;
}
