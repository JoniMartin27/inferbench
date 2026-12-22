import { useEffect, useRef, useState } from "react";
import { Download, ImageIcon, Repeat } from "lucide-react";
import { useI18n } from "../../i18n/index.jsx";
import { formatNumber } from "../../lib/format.js";
import { EMPTY_IMAGE, imageBody, resetForModel } from "../../lib/serveForm.js";
import { useDraft } from "../../state/prefs.jsx";
import { Button, Callout, Card, EmptyState, Meta, Section, cx } from "../../ui/index.js";
import { humanizeError } from "../../lib/errors.js";
import { Elapsed } from "./Elapsed.jsx";
import { ImageForm } from "./ImageForm.jsx";
import { createImage, useImages } from "./imageStore.js";

function saveImage({ image_b64: src, seed }) {
  const a = document.createElement("a");
  a.href = src;
  a.download = `inferbench-${seed}.png`;
  a.click();
}

function Result({ image, reused, onReuse }) {
  const { t, lang } = useI18n();
  return (
    <figure className="flex flex-col gap-4">
      <img
        src={image.image_b64}
        alt={image.prompt}
        width={image.width}
        height={image.height}
        className="max-h-[70vh] w-auto max-w-full scroll-my-20 self-start rounded-xl"
      />
      <figcaption className="flex flex-col gap-3">
        <p className="break-words">{image.prompt}</p>
        <Meta className="text-sm">
          {t("use.image.took", { n: formatNumber(image.elapsed_s, lang, 1) })}
          {`${image.width} × ${image.height}`}
          {t("use.image.seedIs", { seed: image.seed })}
        </Meta>
        <div className="flex flex-wrap gap-2">
          <Button size="sm" icon={Download} onClick={() => saveImage(image)}>
            {t("use.image.download")}
          </Button>
          <Button size="sm" icon={Repeat} onClick={onReuse}>
            {t("use.image.reuse")}
          </Button>
        </div>
        <p role="status" className="text-sm text-muted empty:hidden">
          {reused && t("use.image.reused", { seed: image.seed })}
        </p>
      </figcaption>
    </figure>
  );
}

export function ImageStudio({ status }) {
  const { t } = useI18n();
  const { images, pending, error } = useImages();
  const [saved, setSaved] = useDraft("use.image", { model: status.model_id, form: EMPTY_IMAGE });
  const [shownId, setShownId] = useState(null);
  const results = useRef(null);
  const { form } = saved;
  const setForm = (next) => setSaved({ model: status.model_id, form: next });

  useEffect(() => {
    if (saved.model !== status.model_id) setSaved({ model: status.model_id, form: resetForModel(form) });
  }, [saved.model, status.model_id]); // eslint-disable-line react-hooks/exhaustive-deps

  const shown = images.find((i) => i.id === shownId) ?? images[0];
  const create = async () => {
    setShownId(null);
    // En estrecho, el resultado queda por debajo del formulario.
    const reveal = (el) => el?.scrollIntoView({ block: "nearest" });
    reveal(results.current);
    const created = await createImage(imageBody(form));
    // Si ya está escribiendo la siguiente, la página no se le mueve.
    const writing = document.activeElement?.matches("input, textarea");
    if (created && !writing) requestAnimationFrame(() => reveal(results.current?.parentElement.querySelector("figure img")));
  };
  const reuse = () => {
    setForm({ ...form, seedMode: "fixed", seed: String(shown.seed) });
  };

  return (
    <div className="grid grid-cols-1 items-start gap-8 lg:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]">
      <Section title={t("use.image.form")}>
        <Card>
          <ImageForm
            form={form}
            onChange={setForm}
            defaults={status.image_defaults}
            pending={!!pending}
            onSubmit={create}
          />
        </Card>
      </Section>
      <Section title={t("use.image.results")} description={images.length > 0 && t("use.image.sessionNote")}>
        <div ref={results} role="status" className="scroll-mb-40">
          {pending ? (
            <p className="flex items-center gap-2 text-muted">
              <span aria-hidden className="h-2 w-2 animate-pulse rounded-full bg-accent" />
              {t("use.image.creating")} <Elapsed since={pending.since} />
            </p>
          ) : (
            shown && <span className="sr-only">{t("use.image.created")}</span>
          )}
        </div>
        {error && (
          <Callout tone="bad" live title={t("use.image.failed")}>
            {humanizeError(error, t)}
          </Callout>
        )}
        {shown && <Result image={shown} onReuse={reuse} reused={form.seedMode === "fixed" && form.seed === String(shown.seed)} />}
        {images.length > 1 && (
          <div>
            <h3 className="mb-2 font-semibold">{t("use.image.previous")}</h3>
            <ul className="flex flex-wrap gap-2">
              {images.map((image) => (
                <li key={image.id}>
                  <button
                    type="button"
                    aria-label={t("use.image.show", { prompt: image.prompt })}
                    aria-current={image === shown || undefined}
                    onClick={() => setShownId(image.id)}
                    className={cx("block overflow-hidden rounded-lg border-2", image === shown ? "border-accent" : "border-line hover:border-control")}
                  >
                    <img src={image.image_b64} alt="" className="h-20 w-20 object-cover" />
                  </button>
                </li>
              ))}
            </ul>
          </div>
        )}
        {!shown && !pending && !error && <EmptyState icon={ImageIcon} title={t("use.image.empty")} />}
      </Section>
    </div>
  );
}
