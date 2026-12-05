import { Directive, computed, input, linkedSignal } from '@angular/core';
import type { Release } from '../models/release.model';

function isDiscogsImage(source: string): boolean {
  return source.startsWith('https://i.discogs.com/');
}

@Directive({
  selector: 'img[appReleaseCover]',
  standalone: true,
  host: {
    '[attr.src]': 'src()',
    '(error)': 'tryNextSource()',
  },
})
export class ReleaseCoverDirective {
  readonly release = input.required<Release>({ alias: 'appReleaseCover' });

  private readonly sources = computed(() => {
    const { id, basicInfo } = this.release();
    const originals = [...new Set([basicInfo.coverImage, basicInfo.thumb])].filter(
      (source): source is string => !!source,
    );
    return originals.some(isDiscogsImage) ? [`/cover-art/${id}.webp`, ...originals] : originals;
  });
  private readonly sourceIndex = linkedSignal({ source: this.sources, computation: () => 0 });
  protected readonly src = computed(() => this.sources()[this.sourceIndex()] ?? null);

  protected tryNextSource(): void {
    if (this.src()) this.sourceIndex.update((index) => index + 1);
  }
}
