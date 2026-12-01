
export type ProjectIO = {
  run(argv: string[], cwd: string): Promise<{ exitCode: number; stdout: string; stderr: string }>
  read(path: string): Promise<string | undefined>
  exists(path: string): Promise<boolean>
  write(path: string, text: string): Promise<void>
}

export declare function localSettingsFile(project: string): string
export declare function enablesTaskTools(text: string | undefined): boolean
export declare function withTaskTools(text: string | undefined): string
export declare function enableTaskToolsForProject(project: string, io: ProjectIO): Promise<string>
export declare function withoutTaskTools(text: string | undefined): string
export declare function disableTaskToolsForProject(project: string, io: ProjectIO): Promise<boolean>
