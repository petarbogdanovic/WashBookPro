import * as Sentry from "@sentry/nextjs";
import { breadcrumbOptions, sentryOptions } from "./lib/sentry-options";

Sentry.init({ ...sentryOptions, integrations: [Sentry.breadcrumbsIntegration(breadcrumbOptions)] });
