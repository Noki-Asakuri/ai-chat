import { api } from "@ai-chat/backend/convex/_generated/api";

import { convexQuery } from "@convex-dev/react-query";

/** Kept apart from the component: the route loader needs it, and every page loads the route file. */
export const threadLibraryQuery = convexQuery(api.functions.threads.listThreadLibrary, {});
