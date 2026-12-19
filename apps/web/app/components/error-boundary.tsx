import { Component, type ErrorInfo, type ReactNode } from "react"
import { Button } from "@/components/ui/button"

interface Props {
  children: ReactNode
  resetKey?: string
  /** The app-wide boundary covers the window, so a failed page never stacks under it or scrolls the page. */
  fullscreen?: boolean
}

interface State {
  error: Error | null
}

export class ErrorBoundary extends Component<Props, State> {
  state: State = { error: null }

  static getDerivedStateFromError(error: Error): State {
    return { error }
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error("[ErrorBoundary]", error, info.componentStack)
  }

  componentDidUpdate(prevProps: Props) {
    if (this.state.error && prevProps.resetKey !== this.props.resetKey) {
      this.setState({ error: null })
    }
  }

  render() {
    if (this.state.error) {
      return (
        <div className={this.props.fullscreen ? "fixed inset-0 z-[100] flex items-center justify-center bg-background p-8" : "flex h-full min-h-[240px] w-full flex-col items-center justify-center p-8"}>
          <div className="max-w-md space-y-3 text-left">
            <h2 className="text-[15px] font-semibold text-foreground">This page couldn't load</h2>
            <p className="font-mono text-xs break-words text-muted-foreground">
              {this.state.error.message || "Unexpected render error"}
            </p>
            <div className="flex items-center gap-2 pt-2">
              <Button size="sm" onClick={() => this.setState({ error: null })}>
                Try again
              </Button>
              <Button size="sm" variant="outline" onClick={() => window.location.reload()}>
                Reload page
              </Button>
            </div>
          </div>
        </div>
      )
    }
    return this.props.children
  }
}
