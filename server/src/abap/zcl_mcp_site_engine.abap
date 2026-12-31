CLASS zcl_mcp_site_engine DEFINITION
  PUBLIC
  FINAL
  CREATE PUBLIC.

  " Retail site part of the MCP engine (optional). Reached through ZCL_MCP_CUST_ENGINE, which
  " hands every site_* operation to HANDLE. It turns a plant that the entity copier (org_copy,
  " EC02) created from a reference retail site into a complete retail site, the standard way:
  "
  "   site_check     R  facts about the reference site and the new one, the plant profile row
  "                     the new site needs (RFM_SITE_C_WRF1, as in "Maintain Retail Site
  "                     Parameters") and the new site's T001W row, for the MCP server to patch
  "   site_copy_std  W  SAP's standard copy from a reference site, RFM_SITE_COPY_FROM_REFSITE_RFC
  "                     (the "Manage Retail Sites" copy): creates the site's business partner and
  "                     customer from the reference partner, links them to the plant and copies
  "                     the site master data (WRF1, site assortment, merchandise categories,
  "                     supplying sites, opening hours, classification). Then, as WB01 and SAP's
  "                     own address BAdI do, it points T001W at the customer's address
  "                     (RFM_SITE_ADDRESS_UPDATE) and deletes the plant address the entity copier
  "                     created, when nothing else uses it.
  "   site_parity    R  row counts of the reference site and the new one in every table keyed on
  "                     the domains KUNNR, WERKS, ASORT or BWKEY, plus addresses and classification
  "
  " Nothing is written without COMMIT = 'X'. SAP's functions check their own authorizations
  " (W_BETR_USR, business partner maintenance); the reads check S_TABU_DIS display on T001W.
  " Retail objects are named only dynamically, so the class activates on any release; without
  " SAP's site functions site_copy_std answers that they are missing.
  " The engine, its modes, installation and authorizations: see ZCL_MCP_CUST_ENGINE.
  " Project and full documentation: https://github.com/netweaver1970/abap-config-mcp
  PUBLIC SECTION.
    CLASS-METHODS handle
      IMPORTING iv_json        TYPE string
                iv_version     TYPE string
      RETURNING VALUE(rv_json) TYPE string.

  PRIVATE SECTION.
    TYPES: BEGIN OF ty_req,
             operation TYPE string,
             ref_site  TYPE string,
             site      TYPE string,
             commit    TYPE abap_bool,
             skip      TYPE string,     " site_parity: tables to leave out of the flagged differences, comma-separated
             budget_ms TYPE i,          " site_parity: stop starting counts after this many ms
           END OF ty_req.

    TYPES: BEGIN OF ty_resp,
             status    TYPE string,
             operation TYPE string,
             version   TYPE string,
             messages  TYPE stringtab,
             data_json TYPE string,
           END OF ty_resp.

    TYPES: BEGIN OF ty_w,
             kunnr TYPE c LENGTH 10,
             adrnr TYPE c LENGTH 10,
           END OF ty_w.

    TYPES: BEGIN OF ty_fv,
             field TYPE string,
             value TYPE string,
           END OF ty_fv,
           ty_fv_tt TYPE STANDARD TABLE OF ty_fv WITH DEFAULT KEY.

    TYPES: BEGIN OF ty_check,
             ref_exists       TYPE abap_bool,
             ref_vlfkz        TYPE string,
             ref_kunnr        TYPE string,
             ref_name         TYPE string,
             ref_betrp        TYPE string,
             ref_profile      TYPE abap_bool,   " the reference has its own RFM_SITE_C_WRF1 row
             bp_grouping      TYPE string,      " TWRF2 of the plant profile
             role_grouping    TYPE string,
             std_copy         TYPE abap_bool,   " RFM_SITE_COPY_FROM_REFSITE_RFC exists
             std_address      TYPE abap_bool,   " RFM_SITE_ADDRESS_UPDATE exists
             new_exists       TYPE abap_bool,
             new_vlfkz        TYPE string,
             new_kunnr        TYPE string,
             new_name         TYPE string,
             new_bwkey        TYPE string,
             new_adrnr        TYPE string,
             new_adr_group    TYPE string,
             new_profile      TYPE abap_bool,
             new_bp           TYPE abap_bool,
             new_kna1         TYPE abap_bool,
             new_kna1_adrnr   TYPE string,
             new_kna1_werks   TYPE string,
             new_wrf1         TYPE abap_bool,
             new_wrs1         TYPE abap_bool,
             profile_row      TYPE ty_fv_tt,    " RFM_SITE_C_WRF1 row for the new site
             t001w_row        TYPE ty_fv_tt,    " the new site's current T001W row
           END OF ty_check.

    TYPES: BEGIN OF ty_count,
             table  TYPE string,
             field  TYPE string,
             class  TYPE string,
             ref    TYPE i,
             new    TYPE i,
             flag   TYPE abap_bool,   " differs and not in the skip list
           END OF ty_count,
           ty_count_tt TYPE STANDARD TABLE OF ty_count WITH DEFAULT KEY.

    TYPES: BEGIN OF ty_parity,
             checked    TYPE i,
             skipped    TYPE i,
             complete   TYPE abap_bool,   " every table counted within the budget
             differing  TYPE ty_count_tt, " only the tables whose counts differ
             equal      TYPE i,
             notes      TYPE stringtab,   " addresses, customer, classification
           END OF ty_parity.

    CLASS-METHODS site_check     IMPORTING is_req TYPE ty_req RETURNING VALUE(rs_resp) TYPE ty_resp.
    CLASS-METHODS site_copy_std  IMPORTING is_req TYPE ty_req RETURNING VALUE(rs_resp) TYPE ty_resp.
    CLASS-METHODS site_parity    IMPORTING is_req TYPE ty_req RETURNING VALUE(rs_resp) TYPE ty_resp.

    "! T001W exists in the dictionary (not on CAR, BW and other non-ERP systems).
    CLASS-METHODS has_plants RETURNING VALUE(rv_ok) TYPE abap_bool.
    "! S_TABU_DIS / S_TABU_NAM display on T001W.
    CLASS-METHODS may_read RETURNING VALUE(rv_ok) TYPE abap_bool.
    CLASS-METHODS fm_exists
      IMPORTING iv_fm        TYPE string
      RETURNING VALUE(rv_ok) TYPE abap_bool.
    CLASS-METHODS valid_site
      IMPORTING iv_site      TYPE string
      RETURNING VALUE(rv_ok) TYPE abap_bool.
    "! The site number as a customer / partner number (ALPHA: site 1000 is customer 0000001000).
    CLASS-METHODS cust_of
      IMPORTING iv_site        TYPE string
      RETURNING VALUE(rv_cust) TYPE string.
    "! One row of a table by a WHERE condition, as field/value pairs over the flattened components.
    CLASS-METHODS row_of
      IMPORTING iv_table      TYPE string
                iv_where      TYPE string
                iv_bypass     TYPE abap_bool DEFAULT abap_false
      RETURNING VALUE(rt_fv)  TYPE ty_fv_tt.
    CLASS-METHODS value_of
      IMPORTING it_fv           TYPE ty_fv_tt
                iv_field        TYPE string
      RETURNING VALUE(rv_value) TYPE string.
    "! Messages of the application logs in memory for one site (object W, subobject W_MNT_SITM).
    CLASS-METHODS log_messages
      IMPORTING iv_site        TYPE string
      CHANGING  ct_messages    TYPE stringtab
      RETURNING VALUE(rv_errors) TYPE i.
    CLASS-METHODS to_json
      IMPORTING ia_data        TYPE any
      RETURNING VALUE(rv_json) TYPE string.
ENDCLASS.



CLASS zcl_mcp_site_engine IMPLEMENTATION.

  METHOD handle.
    DATA: ls_req  TYPE ty_req,
          ls_resp TYPE ty_resp.
    TRY.
        /ui2/cl_json=>deserialize( EXPORTING json = iv_json pretty_name = /ui2/cl_json=>pretty_mode-none
                                   CHANGING data = ls_req ).
        ls_req-ref_site = to_upper( condense( ls_req-ref_site ) ).
        ls_req-site     = to_upper( condense( ls_req-site ) ).
        IF valid_site( ls_req-ref_site ) = abap_false OR valid_site( ls_req-site ) = abap_false
        OR ls_req-ref_site = ls_req-site.
          ls_resp-status = 'error'.
          APPEND |{ ls_req-operation } stopped: ref_site and site must be two different site numbers of 1 to 4 letters or digits.| TO ls_resp-messages.
        ELSEIF has_plants( ) = abap_false.
          ls_resp-status = 'error'.
          APPEND |{ ls_req-operation } stopped: this system has no plants (no table T001W), so it has no retail sites. | &&
                 |Run it on the ERP / S/4HANA system that holds the sites.| TO ls_resp-messages.
        ELSEIF may_read( ) = abap_false.
          ls_resp-status = 'error'.
          APPEND |{ ls_req-operation } stopped: no display authorization for plants (S_TABU_DIS / S_TABU_NAM on T001W).| TO ls_resp-messages.
        ELSE.
          CASE to_lower( ls_req-operation ).
            WHEN 'site_check'.    ls_resp = site_check( ls_req ).
            WHEN 'site_copy_std'. ls_resp = site_copy_std( ls_req ).
            WHEN 'site_parity'.   ls_resp = site_parity( ls_req ).
            WHEN OTHERS.
              ls_resp-status = 'error'.
              APPEND |Unknown operation: '{ ls_req-operation }'| TO ls_resp-messages.
          ENDCASE.
        ENDIF.
      CATCH cx_root INTO DATA(lx).
        ls_resp-status = 'error'.
        APPEND |{ ls_req-operation } stopped: { lx->get_text( ) }| TO ls_resp-messages.
    ENDTRY.
    IF ls_resp-status IS INITIAL.
      ls_resp-status = 'ok'.
    ENDIF.
    ls_resp-operation = ls_req-operation.
    ls_resp-version   = iv_version.
    rv_json = to_json( ls_resp ).
  ENDMETHOD.


  METHOD site_check.
    DATA ls_chk TYPE ty_check.

    ls_chk-std_copy    = fm_exists( `RFM_SITE_COPY_FROM_REFSITE_RFC` ).
    ls_chk-std_address = fm_exists( `RFM_SITE_ADDRESS_UPDATE` ).

    " reference site
    DATA(lt_ref) = row_of( iv_table = `T001W` iv_where = |WERKS = '{ is_req-ref_site }'| ).
    ls_chk-ref_exists = xsdbool( lt_ref IS NOT INITIAL ).
    ls_chk-ref_vlfkz  = value_of( it_fv = lt_ref iv_field = `VLFKZ` ).
    ls_chk-ref_kunnr  = value_of( it_fv = lt_ref iv_field = `KUNNR` ).
    ls_chk-ref_name   = value_of( it_fv = lt_ref iv_field = `NAME1` ).
    DATA(lt_ref_wrf1) = VALUE ty_fv_tt( ).
    IF ls_chk-ref_kunnr IS NOT INITIAL.
      lt_ref_wrf1 = row_of( iv_table = `WRF1` iv_where = |LOCNR = '{ ls_chk-ref_kunnr }'| ).
      ls_chk-ref_betrp = value_of( it_fv = lt_ref_wrf1 iv_field = `BETRP` ).
    ENDIF.
    DATA(lt_ref_prof) = row_of( iv_table = `RFM_SITE_C_WRF1` iv_where = |WERKS = '{ is_req-ref_site }'| ).
    ls_chk-ref_profile = xsdbool( lt_ref_prof IS NOT INITIAL ).
    IF ls_chk-ref_betrp IS NOT INITIAL.
      DATA(lt_twrf2) = row_of( iv_table = `TWRF2` iv_where = |BETRP = '{ ls_chk-ref_betrp }'| ).
      ls_chk-bp_grouping   = value_of( it_fv = lt_twrf2 iv_field = `BP_GRP_SITE` ).
      ls_chk-role_grouping = value_of( it_fv = lt_twrf2 iv_field = `RLTGR` ).
    ENDIF.

    " new site
    ls_chk-t001w_row = row_of( iv_table = `T001W` iv_where = |WERKS = '{ is_req-site }'| ).
    ls_chk-new_exists = xsdbool( ls_chk-t001w_row IS NOT INITIAL ).
    ls_chk-new_vlfkz  = value_of( it_fv = ls_chk-t001w_row iv_field = `VLFKZ` ).
    ls_chk-new_kunnr  = value_of( it_fv = ls_chk-t001w_row iv_field = `KUNNR` ).
    ls_chk-new_name   = value_of( it_fv = ls_chk-t001w_row iv_field = `NAME1` ).
    ls_chk-new_bwkey  = value_of( it_fv = ls_chk-t001w_row iv_field = `BWKEY` ).
    ls_chk-new_adrnr  = value_of( it_fv = ls_chk-t001w_row iv_field = `ADRNR` ).
    IF ls_chk-new_adrnr IS NOT INITIAL.
      ls_chk-new_adr_group = value_of( it_fv = row_of( iv_table = `ADRC` iv_where = |ADDRNUMBER = '{ ls_chk-new_adrnr }'| )
                                       iv_field = `ADDR_GROUP` ).
    ENDIF.
    ls_chk-new_profile = xsdbool( row_of( iv_table = `RFM_SITE_C_WRF1` iv_where = |WERKS = '{ is_req-site }'| ) IS NOT INITIAL ).
    DATA(lv_cust) = cust_of( is_req-site ).
    ls_chk-new_bp      = xsdbool( row_of( iv_table = `BUT000` iv_where = |PARTNER = '{ lv_cust }'| ) IS NOT INITIAL ).
    DATA(lt_kna1) = row_of( iv_table = `KNA1` iv_where = |KUNNR = '{ lv_cust }'| ).
    ls_chk-new_kna1       = xsdbool( lt_kna1 IS NOT INITIAL ).
    ls_chk-new_kna1_adrnr = value_of( it_fv = lt_kna1 iv_field = `ADRNR` ).
    ls_chk-new_kna1_werks = value_of( it_fv = lt_kna1 iv_field = `WERKS` ).
    ls_chk-new_wrf1 = xsdbool( row_of( iv_table = `WRF1` iv_where = |LOCNR = '{ lv_cust }'| ) IS NOT INITIAL ).
    ls_chk-new_wrs1 = xsdbool( row_of( iv_table = `WRS1` iv_where = |ASORT = '{ is_req-site }'| ) IS NOT INITIAL ).

    " the plant profile row the new site needs: the reference's own row, else its WRF1 values
    IF lt_ref_prof IS NOT INITIAL.
      ls_chk-profile_row = lt_ref_prof.
    ELSEIF lt_ref_wrf1 IS NOT INITIAL.
      " the table may be empty: take the field list from its DDIC description instead
      DATA lo_struct TYPE REF TO cl_abap_structdescr.
      cl_abap_typedescr=>describe_by_name( EXPORTING  p_name         = `RFM_SITE_C_WRF1`
                                           RECEIVING  p_descr_ref    = DATA(lo_type)
                                           EXCEPTIONS type_not_found = 1 OTHERS = 2 ).
      IF sy-subrc = 0.
        lo_struct ?= lo_type.
        LOOP AT lo_struct->components INTO DATA(ls_comp).
          APPEND VALUE #( field = ls_comp-name value = value_of( it_fv = lt_ref_wrf1 iv_field = CONV #( ls_comp-name ) ) )
            TO ls_chk-profile_row.
        ENDLOOP.
      ENDIF.
    ENDIF.
    LOOP AT ls_chk-profile_row ASSIGNING FIELD-SYMBOL(<fv>).
      IF <fv>-field = `WERKS`.
        <fv>-value = is_req-site.
      ELSEIF <fv>-field = `MANDT`.
        CLEAR <fv>-value.
      ENDIF.
    ENDLOOP.
    DELETE ls_chk-profile_row WHERE field = `MANDT`.

    IF ls_chk-ref_exists = abap_false.
      APPEND |Reference site { is_req-ref_site } does not exist (T001W).| TO rs_resp-messages.
    ELSEIF ls_chk-ref_vlfkz IS INITIAL.
      APPEND |Reference { is_req-ref_site } is a plant, not a retail site (T001W-VLFKZ is blank).| TO rs_resp-messages.
    ELSEIF ls_chk-ref_betrp IS INITIAL.
      APPEND |Reference { is_req-ref_site } has no site master data (WRF1 for customer { ls_chk-ref_kunnr }).| TO rs_resp-messages.
    ELSEIF ls_chk-bp_grouping IS INITIAL.
      APPEND |Plant profile { ls_chk-ref_betrp } has no business partner grouping for sites (TWRF2-BP_GRP_SITE).| TO rs_resp-messages.
    ENDIF.
    rs_resp-status    = 'ok'.
    rs_resp-data_json = to_json( ls_chk ).
  ENDMETHOD.


  METHOD site_copy_std.
    DATA: lv_status TYPE c LENGTH 1,
          lv_flag   TYPE abap_bool,
          lv_supp   TYPE abap_bool,
          lr_sites  TYPE REF TO data.
    FIELD-SYMBOLS <lt_sites> TYPE STANDARD TABLE.

    IF fm_exists( `RFM_SITE_COPY_FROM_REFSITE_RFC` ) = abap_false.
      rs_resp-status = 'error'.
      APPEND |site_copy_std stopped: SAP's site copy RFM_SITE_COPY_FROM_REFSITE_RFC does not exist on this release.| TO rs_resp-messages.
      RETURN.
    ENDIF.
    DATA(lt_w) = row_of( iv_table = `T001W` iv_where = |WERKS = '{ is_req-site }'| ).
    IF lt_w IS INITIAL.
      rs_resp-status = 'error'.
      APPEND |site_copy_std stopped: plant { is_req-site } does not exist yet; copy the reference plant first (org_copy WERKS).| TO rs_resp-messages.
      RETURN.
    ENDIF.
    IF is_req-commit = abap_false.
      rs_resp-status = 'ok'.
      APPEND |DRY RUN — would call RFM_SITE_COPY_FROM_REFSITE_RFC for { is_req-site } from { is_req-ref_site }, then point T001W at the customer address| TO rs_resp-messages.
      RETURN.
    ENDIF.

    " rerun-safe: a site that already has its customer and site master data is not copied again
    DATA(lv_kunnr_now) = value_of( it_fv = lt_w iv_field = `KUNNR` ).
    DATA(lv_done) = xsdbool( lv_kunnr_now IS NOT INITIAL
                             AND row_of( iv_table = `WRF1` iv_where = |LOCNR = '{ lv_kunnr_now }'| ) IS NOT INITIAL ).
    IF lv_done = abap_true.
      APPEND |{ is_req-site } is already a retail site (customer { lv_kunnr_now }, WRF1); the standard copy is skipped.| TO rs_resp-messages.
    ELSE.
    lv_flag = abap_true.
    lv_supp = xsdbool( value_of( it_fv = lt_w iv_field = `VLFKZ` ) = 'B' ).   " distribution centre: supplier too
    CREATE DATA lr_sites TYPE STANDARD TABLE OF (`WERKS`).
    ASSIGN lr_sites->* TO <lt_sites>.
    APPEND INITIAL LINE TO <lt_sites> ASSIGNING FIELD-SYMBOL(<ls_site>).
    ASSIGN COMPONENT `WERKS` OF STRUCTURE <ls_site> TO FIELD-SYMBOL(<lv_werks>).
    <lv_werks> = is_req-site.

    DATA lv_ref TYPE c LENGTH 4.
    lv_ref = is_req-ref_site.
    CALL FUNCTION 'RFM_SITE_COPY_FROM_REFSITE_RFC'
      EXPORTING
        iv_ref_site                    = lv_ref
        iv_siteopeninghourisseld       = lv_flag
        iv_sitemerchcatgisseld         = lv_flag
        iv_sitesupplyingplantisseld    = lv_flag
        iv_bpcustomersalesorgisseld    = lv_flag
        iv_bpcustomercompanycodeisseld = lv_flag
        iv_bpsuppliercompanycodeisseld = lv_supp
        iv_bpsupplierpurchaseorgisseld = lv_supp
        iv_siteclassifctndataisseld    = lv_flag
        iv_profitcenterisseld          = lv_flag
      IMPORTING
        ev_status                      = lv_status
      TABLES
        site                           = <lt_sites>
      EXCEPTIONS
        OTHERS                         = 1.
    DATA(lv_rc) = sy-subrc.
    DATA(lv_errors) = log_messages( EXPORTING iv_site = is_req-site CHANGING ct_messages = rs_resp-messages ).
    IF lv_rc <> 0.
      APPEND |RFM_SITE_COPY_FROM_REFSITE_RFC ended with exception { lv_rc }.| TO rs_resp-messages.
    ENDIF.
    ENDIF.

    " T001W and KNA1 dynamically: the class must also activate where they do not exist (e.g. CAR)
    DATA: lv_kunnr TYPE c LENGTH 10,
          lv_adrnr TYPE c LENGTH 10,
          lv_cust_adrnr TYPE c LENGTH 10.
    DATA(lt_w_now) = row_of( iv_table = `T001W` iv_where = |WERKS = '{ is_req-site }'| iv_bypass = abap_true ).
    lv_kunnr = value_of( it_fv = lt_w_now iv_field = `KUNNR` ).
    lv_adrnr = value_of( it_fv = lt_w_now iv_field = `ADRNR` ).
    IF lv_kunnr IS INITIAL OR lv_errors > 0 OR lv_rc <> 0.
      rs_resp-status = 'error'.
      APPEND |Site { is_req-site } was not completed by the standard copy (T001W-KUNNR '{ lv_kunnr }').| TO rs_resp-messages.
      RETURN.
    ENDIF.

    " the plant address the entity copier created → the customer's address, as WB01 and SAP's address BAdI do
    lv_cust_adrnr = value_of( it_fv = row_of( iv_table = `KNA1` iv_where = |KUNNR = '{ lv_kunnr }'| ) iv_field = `ADRNR` ).
    DATA(ls_w) = VALUE ty_w( kunnr = lv_kunnr adrnr = lv_adrnr ).
    IF lv_cust_adrnr IS NOT INITIAL AND lv_cust_adrnr <> ls_w-adrnr AND fm_exists( `RFM_SITE_ADDRESS_UPDATE` ) = abap_true.
      DATA(lv_old) = ls_w-adrnr.
      CALL FUNCTION 'RFM_SITE_ADDRESS_UPDATE'
        EXPORTING iv_werks = CONV char4( is_req-site )
                  iv_kunnr = ls_w-kunnr
        EXCEPTIONS OTHERS  = 1.
      IF sy-subrc <> 0.
        APPEND |RFM_SITE_ADDRESS_UPDATE failed (sy-subrc { sy-subrc }); T001W keeps address { lv_old }.| TO rs_resp-messages.
      ELSE.
        APPEND |T001W { is_req-site } now uses the customer address { lv_cust_adrnr } (was { lv_old }).| TO rs_resp-messages.
        " delete the old plant address when its only use is this plant
        IF lv_old IS NOT INITIAL.
          SELECT addrnumber, appl_table, appl_field, appl_key, addr_group, owner FROM adrv
            WHERE addrnumber = @lv_old INTO TABLE @DATA(lt_adrv).
          DATA(lv_key) = CONV string( |{ sy-mandt }{ is_req-site }| ).
          IF lines( lt_adrv ) = 1 AND lt_adrv[ 1 ]-appl_table = 'T001W' AND lt_adrv[ 1 ]-appl_key = lv_key.
            DATA(ls_ref_old) = VALUE addr_ref( appl_table = lt_adrv[ 1 ]-appl_table appl_field = lt_adrv[ 1 ]-appl_field
                                               appl_key   = lt_adrv[ 1 ]-appl_key   addr_group = lt_adrv[ 1 ]-addr_group
                                               owner      = lt_adrv[ 1 ]-owner ).
            CALL FUNCTION 'ADDR_DELETE'
              EXPORTING address_number    = lv_old
                        address_reference = ls_ref_old
              EXCEPTIONS OTHERS           = 1.
            IF sy-subrc = 0.
              APPEND |Deleted the plant address { lv_old } the entity copier had created.| TO rs_resp-messages.
            ELSE.
              APPEND |The old plant address { lv_old } could not be deleted (sy-subrc { sy-subrc }); delete it by hand.| TO rs_resp-messages.
            ENDIF.
          ELSE.
            APPEND |The old plant address { lv_old } is used elsewhere too ({ lines( lt_adrv ) } reference(s)); it stays.| TO rs_resp-messages.
          ENDIF.
        ENDIF.
        DATA(ls_ref_new) = VALUE addr_ref( appl_table = 'T001W' appl_field = 'ADRNR' addr_group = 'BP' owner = abap_true
                                           appl_key = |{ sy-mandt }{ is_req-site }| ).
        CALL FUNCTION 'ADDR_REFERENCE_INSERT'
          EXPORTING address_number    = lv_cust_adrnr
                    address_reference = ls_ref_new
          EXCEPTIONS reference_exists = 1 OTHERS = 2.
        IF sy-subrc > 1.
          APPEND |The address reference of T001W { is_req-site } to { lv_cust_adrnr } was not added (sy-subrc { sy-subrc }).| TO rs_resp-messages.
        ENDIF.
        CALL FUNCTION 'ADDR_MEMORY_SAVE' EXCEPTIONS OTHERS = 1.
        IF sy-subrc <> 0.
          APPEND |Saving the address changes failed (ADDR_MEMORY_SAVE sy-subrc { sy-subrc }).| TO rs_resp-messages.
        ENDIF.
      ENDIF.
      COMMIT WORK AND WAIT.
    ENDIF.
    rs_resp-status = 'ok'.
  ENDMETHOD.


  METHOD site_parity.
    DATA: ls_par   TYPE ty_parity,
          lv_ref   TYPE i,
          lv_new   TYPE i,
          lv_where TYPE string,
          lv_rc    TYPE sy-subrc.
    DATA(lv_budget) = COND i( WHEN is_req-budget_ms > 0 THEN is_req-budget_ms ELSE 40000 ).
    GET RUN TIME FIELD DATA(lv_t0).
    SPLIT to_upper( is_req-skip ) AT ',' INTO TABLE DATA(lt_skip).
    LOOP AT lt_skip ASSIGNING FIELD-SYMBOL(<skip>).
      <skip> = condense( <skip> ).
    ENDLOOP.

    ls_par-complete = abap_true.
    DATA(lt_doms) = VALUE stringtab( ( `KUNNR` ) ( `WERKS` ) ( `ASORT` ) ( `BWKEY` ) ).
    LOOP AT lt_doms INTO DATA(lv_dom).
      DATA(lv_dname) = CONV domname( lv_dom ).
      DATA(lv_ref_key) = COND string( WHEN lv_dom = `KUNNR` THEN cust_of( is_req-ref_site ) ELSE is_req-ref_site ).
      DATA(lv_new_key) = COND string( WHEN lv_dom = `KUNNR` THEN cust_of( is_req-site ) ELSE is_req-site ).
      SELECT DISTINCT l~tabname, l~fieldname, t~contflag
        FROM dd03l AS l
        INNER JOIN dd02l AS t ON t~tabname = l~tabname AND t~as4local = l~as4local AND t~as4vers = l~as4vers
        WHERE l~domname = @lv_dname AND l~keyflag = @abap_true AND l~as4local = 'A'
          AND t~tabclass = 'TRANSP' AND t~contflag NOT IN ('L', 'W')
        ORDER BY l~tabname, l~fieldname
        INTO TABLE @DATA(lt_tab).
      LOOP AT lt_tab INTO DATA(ls_tab).
        GET RUN TIME FIELD DATA(lv_t).
        IF ( lv_t - lv_t0 ) / 1000 > lv_budget.
          ls_par-complete = abap_false.
          EXIT.
        ENDIF.
        ls_par-checked += 1.
        CALL FUNCTION 'DB_EXISTS_TABLE' EXPORTING tabname = ls_tab-tabname IMPORTING subrc = lv_rc.
        IF lv_rc <> 0.
          ls_par-skipped += 1.
          CONTINUE.
        ENDIF.
        CLEAR: lv_ref, lv_new.
        TRY.
            lv_where = |{ ls_tab-fieldname } = @lv_ref_key|.
            SELECT COUNT(*) FROM (ls_tab-tabname) WHERE (lv_where) INTO @lv_ref.
            lv_where = |{ ls_tab-fieldname } = @lv_new_key|.
            SELECT COUNT(*) FROM (ls_tab-tabname) WHERE (lv_where) INTO @lv_new.
          CATCH cx_root.
            ls_par-skipped += 1.
            CONTINUE.
        ENDTRY.
        IF lv_ref = 0 AND lv_new = 0.
          CONTINUE.
        ENDIF.
        IF lv_ref = lv_new.
          ls_par-equal += 1.
          CONTINUE.
        ENDIF.
        APPEND VALUE #( table = ls_tab-tabname field = ls_tab-fieldname class = ls_tab-contflag
                        ref = lv_ref new = lv_new
                        flag = xsdbool( NOT line_exists( lt_skip[ table_line = CONV string( ls_tab-tabname ) ] ) ) )
          TO ls_par-differing.
      ENDLOOP.
      IF ls_par-complete = abap_false.
        EXIT.
      ENDIF.
    ENDLOOP.

    " addresses and classification, not keyed on the site number
    LOOP AT VALUE stringtab( ( is_req-ref_site ) ( is_req-site ) ) INTO DATA(lv_obj).
      DATA(lt_wn) = row_of( iv_table = `T001W` iv_where = |WERKS = '{ lv_obj }'| ).
      CHECK lt_wn IS NOT INITIAL.
      DATA(lv_wk) = value_of( it_fv = lt_wn iv_field = `KUNNR` ).
      DATA(lv_wa) = value_of( it_fv = lt_wn iv_field = `ADRNR` ).
      DATA(lv_grp) = value_of( it_fv = row_of( iv_table = `ADRC` iv_where = |ADDRNUMBER = '{ lv_wa }'| ) iv_field = `ADDR_GROUP` ).
      DATA(lt_kn) = row_of( iv_table = `KNA1` iv_where = |KUNNR = '{ lv_wk }'| ).
      DATA(lv_ka) = value_of( it_fv = lt_kn iv_field = `ADRNR` ).
      APPEND |{ lv_obj }: T001W-KUNNR { lv_wk }, T001W-ADRNR { lv_wa } (group { lv_grp }), | &&
             |KNA1-ADRNR { lv_ka }, KNA1-WERKS { value_of( it_fv = lt_kn iv_field = `WERKS` ) }| &&
             COND string( WHEN lv_wa = lv_ka AND lv_wa IS NOT INITIAL THEN `, one shared address` ) TO ls_par-notes.
      DATA(lv_kssk) = 0.
      DATA(lv_ausp) = 0.
      TRY.
          SELECT COUNT(*) FROM ('KSSK') WHERE objek = @lv_obj INTO @lv_kssk.
          SELECT COUNT(*) FROM ('AUSP') WHERE objek = @lv_obj INTO @lv_ausp.
        CATCH cx_root.
          CLEAR: lv_kssk, lv_ausp.
      ENDTRY.
      APPEND |{ lv_obj }: classification KSSK { lv_kssk }, AUSP { lv_ausp }| TO ls_par-notes.
    ENDLOOP.

    rs_resp-status    = 'ok'.
    rs_resp-data_json = to_json( ls_par ).
  ENDMETHOD.


  METHOD has_plants.
    SELECT SINGLE @abap_true FROM dd02l WHERE tabname = 'T001W' AND as4local = 'A' INTO @rv_ok.
  ENDMETHOD.


  METHOD may_read.
    CALL FUNCTION 'VIEW_AUTHORITY_CHECK'
      EXPORTING view_action                    = 'S'
                view_name                      = 'T001W'
                no_warning_for_clientindep     = abap_true
      EXCEPTIONS no_authority                  = 1
                 no_clientindependent_authority = 2
                 no_linedependent_authority     = 3
                 OTHERS                         = 4.
    rv_ok = xsdbool( sy-subrc = 0 ).
  ENDMETHOD.


  METHOD fm_exists.
    DATA lv_fm TYPE rs38l_fnam.
    lv_fm = iv_fm.
    CALL FUNCTION 'FUNCTION_EXISTS' EXPORTING funcname = lv_fm EXCEPTIONS function_not_exist = 1 OTHERS = 2.
    rv_ok = xsdbool( sy-subrc = 0 ).
  ENDMETHOD.


  METHOD valid_site.
    rv_ok = xsdbool( iv_site IS NOT INITIAL AND strlen( iv_site ) <= 4
                     AND iv_site CO 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789' ).
  ENDMETHOD.


  METHOD row_of.
    DATA lr_row TYPE REF TO data.
    FIELD-SYMBOLS <ls_row> TYPE any.
    TRY.
        CREATE DATA lr_row TYPE (iv_table).
        ASSIGN lr_row->* TO <ls_row>.
        IF iv_bypass = abap_true.
          SELECT SINGLE * FROM (iv_table) WHERE (iv_where) INTO @<ls_row> BYPASSING BUFFER.
        ELSE.
          SELECT SINGLE * FROM (iv_table) WHERE (iv_where) INTO @<ls_row>.
        ENDIF.
        IF sy-subrc <> 0.
          RETURN.
        ENDIF.
        DATA(lo_struct) = CAST cl_abap_structdescr( cl_abap_typedescr=>describe_by_data( <ls_row> ) ).
        " COMPONENTS is flattened: fields inside DDIC includes are listed too
        LOOP AT lo_struct->components INTO DATA(ls_comp).
          ASSIGN COMPONENT ls_comp-name OF STRUCTURE <ls_row> TO FIELD-SYMBOL(<lv>).
          CHECK sy-subrc = 0.
          APPEND VALUE #( field = ls_comp-name value = |{ <lv> }| ) TO rt_fv.
        ENDLOOP.
      CATCH cx_root.
        CLEAR rt_fv.   " table missing on this release, or not readable
    ENDTRY.
  ENDMETHOD.


  METHOD cust_of.
    DATA lv_kunnr TYPE c LENGTH 10.
    CALL FUNCTION 'CONVERSION_EXIT_ALPHA_INPUT' EXPORTING input = iv_site IMPORTING output = lv_kunnr.
    rv_cust = lv_kunnr.
  ENDMETHOD.


  METHOD value_of.
    READ TABLE it_fv INTO DATA(ls_fv) WITH KEY field = iv_field.
    IF sy-subrc = 0.
      rv_value = condense( ls_fv-value ).
    ENDIF.
  ENDMETHOD.


  METHOD log_messages.
    DATA: lt_logh TYPE bal_t_logh,
          lt_msgh TYPE bal_t_msgh,
          ls_msg  TYPE bal_s_msg,
          lv_text TYPE c LENGTH 255.
    DATA(ls_filter) = VALUE bal_s_lfil(
      object    = VALUE #( ( sign = 'I' option = 'EQ' low = 'W' ) )
      subobject = VALUE #( ( sign = 'I' option = 'EQ' low = 'W_MNT_SITM' ) )
      extnumber = VALUE #( ( sign = 'I' option = 'EQ' low = iv_site ) ) ).
    CALL FUNCTION 'BAL_GLB_SEARCH_LOG' EXPORTING i_s_log_filter = ls_filter
                                       IMPORTING e_t_log_handle = lt_logh EXCEPTIONS OTHERS = 1.
    IF lt_logh IS INITIAL.
      RETURN.
    ENDIF.
    CALL FUNCTION 'BAL_GLB_SEARCH_MSG' EXPORTING i_t_log_handle = lt_logh
                                       IMPORTING e_t_msg_handle = lt_msgh EXCEPTIONS OTHERS = 1.
    LOOP AT lt_msgh INTO DATA(ls_h).
      CALL FUNCTION 'BAL_LOG_MSG_READ' EXPORTING i_s_msg_handle = ls_h IMPORTING e_s_msg = ls_msg EXCEPTIONS OTHERS = 1.
      CHECK sy-subrc = 0.
      MESSAGE ID ls_msg-msgid TYPE 'S' NUMBER ls_msg-msgno
        WITH ls_msg-msgv1 ls_msg-msgv2 ls_msg-msgv3 ls_msg-msgv4 INTO lv_text.
      APPEND |{ ls_msg-msgty } { ls_msg-msgid } { ls_msg-msgno }: { lv_text }| TO ct_messages.
      IF ls_msg-msgty CA 'EAX'.
        rv_errors += 1.
      ENDIF.
    ENDLOOP.
  ENDMETHOD.


  METHOD to_json.
    /ui2/cl_json=>serialize( EXPORTING data = ia_data pretty_name = /ui2/cl_json=>pretty_mode-none
                             RECEIVING r_json = rv_json ).
  ENDMETHOD.

ENDCLASS.
