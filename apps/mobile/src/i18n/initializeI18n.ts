import { initializeGT } from "gt-react-native";

import { DEFAULT_LOCALE, SUPPORTED_LOCALES } from "./locales";

// Committed catalogs, so forks and offline installs never reach GT's CDN. English is the source.
// Required on demand: Metro runs every statically imported module at startup, and only one
// locale's catalog (and plural rules data) is ever used.
const CATALOGS: Readonly<Record<string, () => unknown>> = {
  es: () => {
    require("@formatjs/intl-pluralrules/locale-data/es");
    return require("./translations/es.json");
  },
  zh: () => {
    require("@formatjs/intl-pluralrules/locale-data/zh");
    return require("./translations/zh.json");
  },
  "pt-BR": () => {
    require("@formatjs/intl-pluralrules/locale-data/pt");
    return require("./translations/pt-BR.json");
  },
  fr: () => {
    require("@formatjs/intl-pluralrules/locale-data/fr");
    return require("./translations/fr.json");
  },
  de: () => {
    require("@formatjs/intl-pluralrules/locale-data/de");
    return require("./translations/de.json");
  },
  ja: () => {
    require("@formatjs/intl-pluralrules/locale-data/ja");
    return require("./translations/ja.json");
  },
  ko: () => {
    require("@formatjs/intl-pluralrules/locale-data/ko");
    return require("./translations/ko.json");
  },
  pl: () => {
    require("@formatjs/intl-pluralrules/locale-data/pl");
    return require("./translations/pl.json");
  },
  ru: () => {
    require("@formatjs/intl-pluralrules/locale-data/ru");
    return require("./translations/ru.json");
  },
  sv: () => {
    require("@formatjs/intl-pluralrules/locale-data/sv");
    return require("./translations/sv.json");
  },
};

initializeGT({
  defaultLocale: DEFAULT_LOCALE,
  locales: [...SUPPORTED_LOCALES],
  loadTranslations: async (locale: string) => CATALOGS[locale]?.() ?? {},
});
