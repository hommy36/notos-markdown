import { useEffect, useState } from 'react';
import { ChevronLeft, ChevronRight, X, ZoomIn, ZoomOut } from 'lucide-react';
import { IconButton } from '../common/Button';

interface LightboxProps {
  images: { src: string; alt: string }[];
  index: number;
  onClose: () => void;
}

export function Lightbox({ images, index, onClose }: LightboxProps) {
  const [current, setCurrent] = useState(index);
  const [zoom, setZoom] = useState(1);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
      if (event.key === 'ArrowRight') setCurrent((c) => (c + 1) % images.length);
      if (event.key === 'ArrowLeft') setCurrent((c) => (c - 1 + images.length) % images.length);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [images.length, onClose]);

  const image = images[current];
  if (!image) return null;
  return (
    <div className="notos-lightbox" onMouseDown={onClose}>
      <div className="notos-lightbox-bar" onMouseDown={(e) => e.stopPropagation()}>
        <span className="notos-lightbox-count">
          {current + 1} / {images.length}
        </span>
        <IconButton label="缩小" onClick={() => setZoom((z) => Math.max(0.5, z - 0.25))}>
          <ZoomOut size={16} />
        </IconButton>
        <IconButton label="放大" onClick={() => setZoom((z) => Math.min(3, z + 0.25))}>
          <ZoomIn size={16} />
        </IconButton>
        <IconButton label="关闭" onClick={onClose}>
          <X size={16} />
        </IconButton>
      </div>
      <div className="notos-lightbox-stage" onMouseDown={(e) => e.stopPropagation()}>
        <img
          src={image.src}
          alt={image.alt}
          style={{ transform: 'scale(' + zoom + ')' }}
          className="notos-lightbox-image"
        />
      </div>
      {images.length > 1 ? (
        <>
          <button
            type="button"
            className="notos-lightbox-nav is-prev"
            aria-label="上一张"
            onMouseDown={(e) => e.stopPropagation()}
            onClick={() => setCurrent((c) => (c - 1 + images.length) % images.length)}
          >
            <ChevronLeft size={22} />
          </button>
          <button
            type="button"
            className="notos-lightbox-nav is-next"
            aria-label="下一张"
            onMouseDown={(e) => e.stopPropagation()}
            onClick={() => setCurrent((c) => (c + 1) % images.length)}
          >
            <ChevronRight size={22} />
          </button>
        </>
      ) : null}
    </div>
  );
}

export function SvgViewer({ svg, onClose }: { svg: string; onClose: () => void }) {
  const [zoom, setZoom] = useState(1);
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);
  return (
    <div className="notos-lightbox" onMouseDown={onClose}>
      <div className="notos-lightbox-bar" onMouseDown={(e) => e.stopPropagation()}>
        <IconButton label="缩小" onClick={() => setZoom((z) => Math.max(0.5, z - 0.25))}>
          <ZoomOut size={16} />
        </IconButton>
        <IconButton label="放大" onClick={() => setZoom((z) => Math.min(3, z + 0.25))}>
          <ZoomIn size={16} />
        </IconButton>
        <IconButton label="关闭" onClick={onClose}>
          <X size={16} />
        </IconButton>
      </div>
      <div
        className="notos-lightbox-stage notos-lightbox-svg"
        onMouseDown={(e) => e.stopPropagation()}
        style={{ transform: 'scale(' + zoom + ')' }}
        dangerouslySetInnerHTML={{ __html: svg }}
      />
    </div>
  );
}
