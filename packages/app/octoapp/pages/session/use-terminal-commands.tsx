import { useCommand, type CommandOption } from "@/context/command"
import { useLanguage } from "@/context/language"
import { useTerminal } from "@/context/terminal"
import { useSessionLayout } from "@/pages/session/session-layout"

/**
 * D12① / M11-0-6: the terminal commands for the reachable session pages.
 *
 * `/make/:id` and `/insight/:id` do not consume `useSessionCommands`, so
 * without this the desktop menu (`terminal.toggle`) and the keybindings
 * (`ctrl+\`` / `ctrl+alt+t`) had nothing to trigger.
 */
export function useTerminalCommands() {
  const command = useCommand()
  const language = useLanguage()
  const terminal = useTerminal()
  const { view } = useSessionLayout()

  const withCategory = (category: string) => {
    return (option: Omit<CommandOption, "category">): CommandOption => ({
      ...option,
      category,
    })
  }
  const viewCommand = withCategory(language.t("command.category.view"))
  const terminalCommand = withCategory(language.t("command.category.terminal"))

  command.register("terminal", () => [
    viewCommand({
      id: "terminal.toggle",
      title: language.t("command.terminal.toggle"),
      keybind: "ctrl+`",
      slash: "terminal",
      onSelect: () => view().terminal.toggle(),
    }),
    terminalCommand({
      id: "terminal.new",
      title: language.t("command.terminal.new"),
      description: language.t("command.terminal.new.description"),
      keybind: "ctrl+alt+t",
      onSelect: () => {
        if (terminal.all().length > 0) terminal.new()
        view().terminal.open()
      },
    }),
  ])
}
