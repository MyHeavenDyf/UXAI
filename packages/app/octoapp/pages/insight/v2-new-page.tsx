import { GlobalMakeGroupsProvider } from "@/context/make-groups"
import { MakeV2NewPage } from "@/pages/make/new-page"
import { InsightV2Sidebar } from "./sidebar"

export function InsightV2NewPage() {
  return (
    <GlobalMakeGroupsProvider namespace="insight">
      <div class="size-full flex overflow-hidden">
        <InsightV2Sidebar />
        <div class="flex-1 min-w-0 overflow-hidden">
          <MakeV2NewPage scope="insight" routeBase="/insight" agent="octo_insight" />
        </div>
      </div>
    </GlobalMakeGroupsProvider>
  )
}
