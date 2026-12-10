export class DraftSaveGuard {
  private revision = 0;

  markEdited(): void {
    this.revision += 1;
  }

  async save<T>(snapshot: T, persist: (snapshot: T) => Promise<void>): Promise<boolean> {
    const revisionAtStart = this.revision;
    await persist(snapshot);
    return this.revision === revisionAtStart;
  }
}
