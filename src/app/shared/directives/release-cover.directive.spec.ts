import { Component, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { ReleaseCoverDirective } from './release-cover.directive';
import type { Release } from '../models/release.model';

const original = 'https://i.discogs.com/cover.jpeg';
const thumb = 'https://i.discogs.com/thumb.jpeg';

function release(id: number, coverImage?: string, thumbnail?: string): Release {
  return {
    id,
    instanceId: id,
    basicInfo: { title: 'Record', artists: [], formats: [], coverImage, thumb: thumbnail },
    playCount: 0,
    dateAdded: new Date(),
  };
}

@Component({
  imports: [ReleaseCoverDirective],
  template: '<img [appReleaseCover]="record()" alt="Album artwork" />',
})
class TestHost {
  readonly record = signal(release(42, original, thumb));
}

describe(ReleaseCoverDirective.name, () => {
  it('prefers a saved cover and tries the original and the thumbnail at most once', () => {
    const fixture = TestBed.createComponent(TestHost);
    fixture.detectChanges();
    const image: HTMLImageElement = fixture.nativeElement.querySelector('img');
    const fail = () => {
      image.dispatchEvent(new Event('error'));
      fixture.detectChanges();
    };

    expect(image.getAttribute('src')).toBe('/cover-art/42.webp');
    fail();
    expect(image.getAttribute('src')).toBe(original);
    fail();
    expect(image.getAttribute('src')).toBe(thumb);
    fail();
    expect(image.hasAttribute('src')).toBe(false);
    fail();
    expect(image.hasAttribute('src')).toBe(false);

    fixture.componentInstance.record.set(release(43, thumb, thumb));
    fixture.detectChanges();
    expect(image.getAttribute('src')).toBe('/cover-art/43.webp');
    fail();
    expect(image.getAttribute('src')).toBe(thumb);
    fail();
    expect(image.hasAttribute('src')).toBe(false);
  });

  it('leaves artwork from other sources unchanged', () => {
    const fixture = TestBed.createComponent(TestHost);
    fixture.componentInstance.record.set(release(42, '/my-cover.png'));
    fixture.detectChanges();
    const image: HTMLImageElement = fixture.nativeElement.querySelector('img');
    expect(image.getAttribute('src')).toBe('/my-cover.png');
  });
});
