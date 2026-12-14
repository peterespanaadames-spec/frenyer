import { useNavigate } from 'react-router-dom';
import { getBusinessProfile } from '../../../lib/businessProfile';
import { M2PageHead } from '../ui';

/** Perfil mínimo de la bodega: nombre, RIF y WhatsApp. */
export function Mobile2Profile() {
  const navigate = useNavigate();
  const business = getBusinessProfile();

  return (
    <div className="m2-screen">
      <M2PageHead title="Perfil" onBack={() => navigate(-1)} />

      <div className="m2-profile">
        <p className="m2-profile__brand">LA ÑAPA</p>
        <h2 className="m2-profile__name">{business.businessName}</h2>

        <dl className="m2-profile__list">
          <div className="m2-profile__row">
            <dt>RIF</dt>
            <dd>{business.rif || 'Sin registrar'}</dd>
          </div>
          <div className="m2-profile__row">
            <dt>WhatsApp</dt>
            <dd>{business.whatsapp || 'Sin registrar'}</dd>
          </div>
        </dl>
      </div>
    </div>
  );
}
