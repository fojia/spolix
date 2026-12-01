import enAdmin from './locales/en/admin.json';
import enAuth from './locales/en/auth.json';
import enCommon from './locales/en/common.json';
import enEmails from './locales/en/emails.json';
import enErrors from './locales/en/errors.json';
import enIssues from './locales/en/issues.json';
import enPages from './locales/en/pages.json';
import enProjects from './locales/en/projects.json';
import enSprints from './locales/en/sprints.json';
import enTemplates from './locales/en/templates.json';
import enViews from './locales/en/views.json';
import ruAdmin from './locales/ru/admin.json';
import ruAuth from './locales/ru/auth.json';
import ruCommon from './locales/ru/common.json';
import ruEmails from './locales/ru/emails.json';
import ruErrors from './locales/ru/errors.json';
import ruIssues from './locales/ru/issues.json';
import ruPages from './locales/ru/pages.json';
import ruProjects from './locales/ru/projects.json';
import ruSprints from './locales/ru/sprints.json';
import ruTemplates from './locales/ru/templates.json';
import ruViews from './locales/ru/views.json';

export const NAMESPACES = [
  'common',
  'auth',
  'admin',
  'errors',
  'templates',
  'projects',
  'issues',
  'pages',
  'views',
  'sprints',
  'emails',
] as const;
export type Namespace = (typeof NAMESPACES)[number];

export const resources = {
  en: {
    common: enCommon,
    auth: enAuth,
    admin: enAdmin,
    errors: enErrors,
    templates: enTemplates,
    projects: enProjects,
    issues: enIssues,
    pages: enPages,
    views: enViews,
    sprints: enSprints,
    emails: enEmails,
  },
  ru: {
    common: ruCommon,
    auth: ruAuth,
    admin: ruAdmin,
    errors: ruErrors,
    templates: ruTemplates,
    projects: ruProjects,
    issues: ruIssues,
    pages: ruPages,
    views: ruViews,
    sprints: ruSprints,
    emails: ruEmails,
  },
} as const;

export const defaultNS: Namespace = 'common';
